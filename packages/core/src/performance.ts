/** Optional diagnostics. All callers must be guarded by the build-time flag. */
export interface MetricSeries { count: number; totalMs: number; maxMs: number; samples: number[] }
export interface MetricSession {
  startedAt: number;
  timeOrigin: number;
  stages: Map<string, MetricSeries>;
  commits: number[];
  ready: number[];
  last: Partial<Record<"commits" | "ready", { document: object; time: number }>>;
}
export interface MetricToken { session: MetricSession; start: number }
let current: MetricSession | undefined;
let parentSession: (() => MetricSession | undefined) | undefined;
/** Same-origin composition viewports contribute to their host's capture. */
export function connectMetrics(read: (() => MetricSession | undefined) | undefined) { parentSession = read; }
export function getMetricSession() { return current ?? parentSession?.(); }
const LIMIT = 20000;
export function startMetrics(): MetricSession {
  current = { startedAt: performance.now(), timeOrigin: performance.timeOrigin, stages: new Map(), commits: [], ready: [], last: {} };
  return current;
}
export function stopMetrics(session: MetricSession) {
  if (current === session) current = undefined;
}
export function beginMetric(): MetricToken | undefined {
  const session = getMetricSession();
  return session ? { session, start: performance.now() } : undefined;
}
export function endMetric(token: MetricToken | undefined, stage: string) {
  const session = getMetricSession();
  if (!token || session !== token.session) return;
  const elapsed = performance.now() - token.start;
  let row = session.stages.get(stage);
  if (!row) { row = { count: 0, totalMs: 0, maxMs: 0, samples: [] }; session.stages.set(stage, row); }
  row.count++; row.totalMs += elapsed; row.maxMs = Math.max(row.maxMs, elapsed);
  if (row.samples.length < LIMIT) row.samples.push(elapsed);
}
export function measureMetric<T>(stage: string, work: () => T): T {
  const token = beginMetric();
  try { return work(); } finally { endMetric(token, stage); }
}
export function recordPreviewMetric(kind: 'commits' | 'ready', document?: object, time?: number) {
  const session = getMetricSession();
  if (!session) return;
  if (document && time !== undefined) {
    const previous = session.last[kind];
    if (previous?.document === document && previous.time === time) return;
    session.last[kind] = { document, time };
  }
  if (session[kind].length < LIMIT) session[kind].push(performance.now() + (performance.timeOrigin - session.timeOrigin));
}
export function summarizeSamples(samples: readonly number[]) {
  const sorted = [...samples].sort((a,b) => a-b);
  const percentile = (p:number) => sorted.length ? sorted[Math.ceil(sorted.length*p)-1] : null;
  return { p50Ms: percentile(.5), p95Ms: percentile(.95), maxMs: sorted.length ? sorted[sorted.length-1] : null };
}
