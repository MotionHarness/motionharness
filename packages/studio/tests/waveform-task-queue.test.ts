import {afterEach,expect,it,vi} from 'vitest';
import {createWaveformTaskQueue} from '../src/studio/waveform-task-queue.js';
afterEach(()=>vi.useRealTimers());
const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
it('bounds concurrency and lets visible and edited work overtake queued background work',async()=>{
 const queue=createWaveformTaskQueue({concurrency:1}),controller=new AbortController(),order:string[]=[],complete:(()=>void)[]=[];
 const load=(name:string)=>async()=>{order.push(name);await new Promise<void>(resolve=>complete.push(resolve));return name;};
 const first=queue.schedule(load('first'),controller.signal,'background'),background=queue.schedule(load('background'),controller.signal,'background'),visible=queue.schedule(load('visible'),controller.signal,'visible'),edited=queue.schedule(load('edited'),controller.signal,'background');
 edited.setPriority('interaction');await flush();expect(order).toEqual(['first']);
 complete.shift()!();await first.promise;await flush();expect(order).toEqual(['first','edited']);
 complete.shift()!();await edited.promise;await flush();expect(order).toEqual(['first','edited','visible']);
 complete.shift()!();await visible.promise;await flush();complete.shift()!();await background.promise;
 expect(order).toEqual(['first','edited','visible','background']);queue.dispose();
});
it('lets the new viewport overtake work whose subscribers moved away, while still completing that work',async()=>{
 const queue=createWaveformTaskQueue({concurrency:1}),signal=new AbortController().signal,order:string[]=[];let release!:()=>void;
 const first=queue.schedule(async()=>{await new Promise<void>(resolve=>release=resolve);},signal,'background');
 const oldView=queue.schedule(async()=>{order.push('old');},signal,'visible'),newView=queue.schedule(async()=>{order.push('new');},signal,'visible');
 oldView.setPriority('background');await flush();release();await first.promise;await Promise.all([oldView.promise,newView.promise]);
 expect(order).toEqual(['new','old']);queue.dispose();
});
it('settles stalled jobs, aborts their worker signal and releases the slot',async()=>{
 vi.useFakeTimers();const queue=createWaveformTaskQueue({concurrency:1,timeoutMs:50}),controller=new AbortController();let signal:AbortSignal|undefined;
 const stalled=queue.schedule(async next=>{signal=next;return new Promise<void>(()=>{});},controller.signal,'background');
 const failed=expect(stalled.promise).rejects.toMatchObject({name:'TimeoutError'}),next=queue.schedule(async()=>42,controller.signal,'visible');
 await vi.advanceTimersByTimeAsync(50);await failed;expect(signal?.aborted).toBe(true);expect(await next.promise).toBe(42);queue.dispose();
});
it('cancels queued and active jobs on project close without waiting for noncooperative loads',async()=>{
 const queue=createWaveformTaskQueue({concurrency:1}),controller=new AbortController();
 const active=queue.schedule(async()=>new Promise<void>(()=>{}),controller.signal,'visible'),queued=queue.schedule(async()=>1,controller.signal,'background');
 const first=expect(active.promise).rejects.toMatchObject({name:'AbortError'}),second=expect(queued.promise).rejects.toMatchObject({name:'AbortError'});
 queue.dispose();await Promise.all([first,second]);
});
it('settles a rejection without a reason and releases the slot',async()=>{
 const queue=createWaveformTaskQueue({concurrency:1}),signal=new AbortController().signal;
 const failed=queue.schedule(()=>Promise.reject(),signal,'visible');
 const outcome=failed.promise.then(()=>({status:'resolved'}),reason=>({status:'rejected',reason}));
 const next=queue.schedule(async()=>42,signal,'background');
 expect(await next.promise).toBe(42);
 expect(await outcome).toEqual({status:'rejected',reason:undefined});
 queue.dispose();
});
