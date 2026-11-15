import { afterEach, expect, it, vi } from 'vitest';
import { beginMetric, endMetric, getMetricSession, measureMetric, recordPreviewMetric, startMetrics, stopMetrics, summarizeSamples } from '../src/performance.js';
afterEach(()=>vi.restoreAllMocks());
it('keeps idle instrumentation free of clock reads and leaves work unchanged',()=>{
 const clock=vi.spyOn(performance,'now');
 expect(beginMetric()).toBeUndefined();
 expect(measureMetric('idle',()=>42)).toBe(42);
 recordPreviewMetric('commits',{},1);recordPreviewMetric('ready',{},1);endMetric(undefined,'idle');
 expect(getMetricSession()).toBeUndefined();expect(clock).not.toHaveBeenCalled();
});
it('collects only active sessions, ignores late async completions and preserves errors',()=>{
 let time=0;vi.spyOn(performance,'now').mockImplementation(()=>time);
 expect(beginMetric()).toBeUndefined();
 const a=startMetrics(),old=beginMetric();time=5;endMetric(old,'work');recordPreviewMetric('commits');
 expect(a.stages.get('work')?.totalMs).toBe(5);expect(a.commits).toEqual([5]);
 stopMetrics(a);time=10;endMetric(old,'late');expect(a.stages.has('late')).toBe(false);
 const b=startMetrics();endMetric(old,'cross-session');expect(b.stages.size).toBe(0);
 expect(()=>measureMetric('failure',()=>{time=15;throw new Error('original');})).toThrow('original');
 expect(b.stages.get('failure')?.totalMs).toBe(5);stopMetrics(b);
});
it('bounds retained samples without losing totals',()=>{
 const session=startMetrics();for(let i=0;i<20005;i++)measureMetric('work',()=>{});
 expect(session.stages.get('work')?.count).toBe(20005);expect(session.stages.get('work')?.samples.length).toBe(20000);stopMetrics(session);
 expect(summarizeSamples([]).p95Ms).toBeNull();expect(summarizeSamples([1,2,100]).p95Ms).toBe(100);
});

it('counts distinct preview frames, not editor rerenders at the same time',()=>{
 const session=startMetrics(), document={};
 recordPreviewMetric('commits',document,1);recordPreviewMetric('commits',document,1);
 recordPreviewMetric('commits',document,2);recordPreviewMetric('ready',document,2);
 expect(session.commits).toHaveLength(2);expect(session.ready).toHaveLength(1);stopMetrics(session);
});

it('collects an independent viewport module into the active host session and aligns its clock',async()=>{
 vi.resetModules();
 const viewport=await import('../src/performance.js');
 let now=10, origin=1000;
 vi.spyOn(performance,'now').mockImplementation(()=>now);
 vi.spyOn(performance,'timeOrigin','get').mockImplementation(()=>origin);
 const host=startMetrics();
 viewport.connectMetrics(getMetricSession);
 origin=1100; now=5;
 const token=viewport.beginMetric(); now=12;
 viewport.endMetric(token,'viewport.work');viewport.recordPreviewMetric('ready',{},1);
 expect(host.stages.get('viewport.work')?.totalMs).toBe(7);
 expect(host.ready).toEqual([112]);
 stopMetrics(host);
 viewport.endMetric(token,'late');viewport.recordPreviewMetric('ready',{},2);
 expect(host.stages.has('late')).toBe(false);expect(host.ready).toEqual([112]);
 expect(viewport.beginMetric()).toBeUndefined();
 const next=startMetrics();viewport.endMetric(token,'old-session');
 expect(next.stages.size).toBe(0);
 viewport.connectMetrics(undefined);expect(viewport.beginMetric()).toBeUndefined();
 stopMetrics(next);
});
