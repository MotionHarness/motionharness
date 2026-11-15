import { afterEach, expect, it, vi } from 'vitest';
import { ExportRecorder, type PerformanceBatch } from '../src/export-performance.js';
afterEach(()=>vi.useRealTimers());
it('batches all frames and merges late encoded packets without flushing the encoder',async()=>{
 vi.useFakeTimers();const batches:PerformanceBatch[]=[];
 const recorder=new ExportRecorder(2,30,async batch=>{batches.push(batch);});
 for(let index=0;index<500;index++)recorder.frame(index,{startMs:index,totalMs:1});
 expect(batches).toHaveLength(0);
 await recorder.flush();expect(batches).toHaveLength(4);expect(batches.flatMap(b=>b.frames)).toHaveLength(500);
 recorder.encodedStart(10/30);recorder.encoded(10/30,128,true);
 await recorder.finish();
 expect(batches.at(-1)?.frames[0]).toMatchObject({index:10,time:2+10/30,totalMs:1,encodedBytes:128,keyFrame:true});
 const count=batches.length;await vi.advanceTimersByTimeAsync(1000);expect(batches).toHaveLength(count);
});
it('retains failed batches and reports collection failure instead of rejecting export',async()=>{
 let fails=true;const batches:PerformanceBatch[]=[];
 const recorder=new ExportRecorder(0,10,async batch=>{if(fails)throw new Error('offline');batches.push(batch);});
 recorder.frame(0,{totalMs:5});await recorder.flush();fails=false;await recorder.finish();
 expect(batches[0].frames).toHaveLength(1);expect(batches[0].diagnosticError).toContain('offline');
});
