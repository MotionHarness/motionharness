import {afterEach,expect,it,vi} from 'vitest';
import {createExportTask} from '../src/studio/export-task.js';
import {createStudioTransport,type StudioRequest} from '../src/studio/transport.js';
import type {StudioExportOptions} from '../src/studio/export-actions.js';

afterEach(()=>vi.unstubAllGlobals());
const state={document:{revision:2},buildId:'build'};
const options:StudioExportOptions={format:'mp4',width:320,height:180,fps:30,start:0,duration:1,quality:'high',motionBlur:{shutterAngle:180,samples:8}};
it('preview uses the versioned export lifecycle and fetches its completed artifact',async()=>{
 const request=vi.fn(async(path:string,body?:unknown)=>path==='exports/start'?{id:'preview'}:path==='exports/preview/state'?{id:'preview',phase:'completed',saved:true,locked:false}:undefined);
 const fetcher=vi.fn(async()=>new Response(new Blob(['pixels'],{type:'image/png'})));vi.stubGlobal('fetch',fetcher);
 const flush=vi.fn(async()=>{}),refresh=vi.fn(async()=>state);
 const task=createExportTask({request:request as StudioRequest,transport:{flush},read:()=>state,refresh,owner:'studio',artifactUrl:id=>`https://host/${id}`});
 const result=await task.preview(options,{kind:'frame',time:.5},new AbortController().signal,()=>{});
 expect(request).toHaveBeenCalledWith('exports/start',{expectedRevision:2,expectedBuildId:'build',owner:'studio',initiator:{kind:'user'},request:options,preview:{kind:'frame',time:.5}});
 expect(flush).toHaveBeenCalledOnce();expect(result.format).toBe('png');expect(await result.blob.text()).toBe('pixels');
 expect(fetcher).toHaveBeenCalledWith('https://host/preview',expect.any(Object));
});
it('cancels an accepted preview if it is aborted while start is in flight, then waits for host cleanup',async()=>{
 const controller=new AbortController();let polls=0;
 const request=vi.fn(async(path:string)=>{
  if(path==='exports/start'){controller.abort();return {id:'preview'};}
  if(path.endsWith('/state'))return {id:'preview',locked:++polls<2,phase:'cancelled'};
 });
 const task=createExportTask({request:request as StudioRequest,transport:{flush:async()=>{}},read:()=>state,refresh:async()=>state,owner:'studio',artifactUrl:id=>id});
 await expect(task.preview(options,{kind:'clip',time:0},controller.signal,()=>{})).rejects.toThrow();
 expect(request).toHaveBeenCalledWith('exports/preview/cancel',{});expect(polls).toBe(2);
});
it('cancels a preview even if refreshing Studio fails after the host accepts it',async()=>{
 let refreshed=0;
 const request=vi.fn(async(path:string)=>path==='exports/start'?{id:'preview'}:{id:'preview',locked:false,phase:'cancelled'});
 const task=createExportTask({request:request as StudioRequest,transport:{flush:async()=>{}},read:()=>state,refresh:async()=>{if(++refreshed===2)throw new Error('refresh failed');return state;},owner:'studio',artifactUrl:id=>id});
 await expect(task.preview(options,{kind:'frame',time:0},new AbortController().signal,()=>{})).rejects.toThrow('refresh failed');
 expect(request).toHaveBeenCalledWith('exports/preview/cancel',{});
});

it('keeps an accepted preview when a healthy status response takes fifteen seconds',async()=>{
 vi.useFakeTimers();
 const timeout=vi.spyOn(AbortSignal,'timeout').mockImplementation(ms=>{const controller=new AbortController();setTimeout(()=>controller.abort(new DOMException('signal timed out','TimeoutError')),ms);return controller.signal;});
 let cancelled=false;
 const json=(value:unknown)=>new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json'}});
 const fetcher=vi.fn((url:RequestInfo|URL,init?:RequestInit):Promise<Response>=>{
  const path=String(url);
  if(path.endsWith('/exports/start'))return Promise.resolve(json({id:'preview'}));
  if(path.endsWith('/cancel')){cancelled=true;return Promise.resolve(json({cancelled:true}));}
  if(path.endsWith('/state')){
   if(cancelled)return Promise.resolve(json({id:'preview',locked:false,phase:'cancelled'}));
   return new Promise((resolve,reject)=>{setTimeout(()=>resolve(json({id:'preview',locked:false,phase:'completed',saved:true})),15000);init?.signal?.addEventListener('abort',()=>reject(init.signal?.reason),{once:true});});
  }
  return Promise.reject(new Error('Unexpected request'));
 });
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(new Blob(['pixels'],{type:'image/png'}))));
 const transport=createStudioTransport('/api',fetcher as typeof fetch);
 const task=createExportTask({request:transport.request,transport,read:()=>state,refresh:async()=>state,owner:'studio',artifactUrl:id=>`https://host/${id}`});
 try{
  const result=task.preview(options,{kind:'frame',time:0},new AbortController().signal,()=>{}).then(value=>value,error=>error);
  await vi.advanceTimersByTimeAsync(15000);
  expect(cancelled).toBe(false);expect(await result).toMatchObject({format:'png'});
 }finally{timeout.mockRestore();vi.useRealTimers();}
});
