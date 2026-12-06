import {expect,it,vi} from 'vitest';
import {createStudioTransport,createStudioCommands,createOperationTransport} from '../src/studio/transport.js';
const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
it('allows a slow encoder probe to finish after ordinary status reads time out',async()=>{
 vi.useFakeTimers();
 const timeout=vi.spyOn(AbortSignal,'timeout').mockImplementation(ms=>{
  const controller=new AbortController();
  setTimeout(()=>controller.abort(new DOMException('Timed out','TimeoutError')),ms);
  return controller.signal;
 });
 try{
  const formats=['png','wav','gif'];
  const transport=createStudioTransport('/api',(_url,init)=>new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>resolve(json({formats})),35_000);
   init?.signal?.addEventListener('abort',()=>{clearTimeout(timer);reject(init.signal!.reason);},{once:true});
  }));
  const state=expect(transport.request('state')).rejects.toMatchObject({name:'TimeoutError'});
  const capabilities=expect(transport.request('exports/capabilities')).resolves.toEqual({formats});
  await Promise.all([vi.advanceTimersByTimeAsync(35_000),state,capabilities]);
 }finally{timeout.mockRestore();vi.useRealTimers();}
});
it('allows recovery to wait for failed writes without clearing or replaying them',async()=>{
 let finish!:(response:Response)=>void;
 const fetcher=vi.fn(async()=>new Promise<Response>(resolve=>{finish=resolve;})),transport=createStudioTransport('/api',fetcher as typeof fetch);
 const request=transport.request('edit',{}),failure=expect(request).rejects.toThrow('invalid');let settled=false;
 const wait=transport.settle().then(()=>{settled=true;});await Promise.resolve();expect(settled).toBe(false);
 finish(json({error:'invalid'},400));await failure;await wait;expect(settled).toBe(true);expect(transport.read().phase).toBe('error');
 await expect(transport.flush()).rejects.toThrow('invalid');expect(fetcher).toHaveBeenCalledOnce();
});
it('includes local marker preparation in saving status and flushes before navigation',async()=>{
 const transport=createStudioTransport('/api',vi.fn() as any);
 let finish!:()=>void;
 const save=transport.track(new Promise<void>(resolve=>{finish=resolve;}));
 expect(transport.read()).toMatchObject({phase:'saving',pending:1});
 let complete=false;const flushed=transport.flush().then(()=>{complete=true;});
 await Promise.resolve();expect(complete).toBe(false);finish();await save;await flushed;
 expect(transport.read().pending).toBe(0);
 const failed=transport.track(Promise.reject(Error('Capture version changed')));
 await expect(failed).rejects.toThrow('Capture version changed');expect(transport.read().phase).toBe('error');
});
it('tracks actual pending writes while reads/preferences leave save status alone',async()=>{
 let resolve!:(value:Response)=>void;const fetcher=vi.fn((_input:RequestInfo|URL,_init?:RequestInit)=>new Promise<Response>(r=>resolve=r));const transport=createStudioTransport('/api',fetcher as typeof fetch);
 const write=transport.request('assets/import',{origin:'agent',name:'image.svg',base64:'bytes'});expect(transport.read().phase).toBe('saving');await Promise.resolve();expect(JSON.parse(fetcher.mock.calls[0][1]!.body as string).origin).toBe('studio');
 let flushed=false;const drain=transport.flush().then(()=>{flushed=true;});expect(flushed).toBe(false);resolve(json({document:{revision:2}}));await write;await drain;expect(transport.read()).toMatchObject({phase:'saved',pending:0,savedRevision:2});
 const previous=transport.read();const poll=transport.request('state');await Promise.resolve();resolve(json({document:{revision:3}}));await poll;expect(transport.read()).toBe(previous);
});
it('sends the selected original with edit versions and cancels the transfer when Studio closes',async()=>{
 const fetcher=vi.fn((_input:RequestInfo|URL,init?:RequestInit)=>new Promise<Response>((_,reject)=>{
  const signal=init!.signal!;
  if(signal.aborted){reject(signal.reason);return;}
  signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
 }));
 const transport=createStudioTransport('/api',fetcher);
 const commands=createStudioCommands({transport,read:()=>({document:{revision:3},buildId:'preview'}),publish:async()=>{},locked:()=>false});
 const file=new File(['original bytes'],'声音.wav',{type:'audio/wav'});
 const upload=commands.mutate('assets/import',{name:file.name,file});
 const cancelled=expect(upload).rejects.toMatchObject({name:'AbortError'});
 await vi.waitFor(()=>expect(fetcher).toHaveBeenCalledOnce());
 const init=fetcher.mock.calls[0][1]!;
 expect(init.method).toBe('POST');
 expect(init.headers).toBeUndefined();
 const body=init.body as FormData;
 expect(body.get('file')).toBe(file);
 expect(JSON.parse(body.get('metadata') as string)).toEqual({name:file.name,expectedRevision:3,expectedBuildId:'preview',origin:'studio'});
 transport.close();
 await cancelled;
});
it('never retries uncertain errors and a concurrent success cannot erase a failed write',async()=>{
 const resolvers:Array<(value:Response)=>void>=[];const fetcher=vi.fn((_input:RequestInfo|URL,_init?:RequestInit)=>new Promise<Response>(resolve=>resolvers.push(resolve)));const transport=createStudioTransport('/api',fetcher as typeof fetch);
 const a=transport.request('batch',{}),b=transport.request('settings',{});await Promise.resolve();const rejected=expect(a).rejects.toThrow(/changed/);resolvers[0](json({error:'Document changed'},409));await rejected;resolvers[1](json({document:{revision:3}}));await b;
 expect(transport.read().phase).toBe('conflict');await expect(transport.flush()).rejects.toThrow(/changed/);expect(fetcher).toHaveBeenCalledTimes(2);transport.acknowledgeFailure();expect(transport.read().phase).toBe('saved');
 transport.close();await expect(transport.request('state')).rejects.toThrow(/closed/);
});
it('commands capture explicit gesture versions and refuse locked edits before transmission',async()=>{
 const fetcher=vi.fn(async(_input:RequestInfo|URL,_init?:RequestInit)=>json({document:{revision:5},buildId:'new'}));const transport=createStudioTransport('/api',fetcher as typeof fetch);let locked=false;const publish=vi.fn(async()=>{});
 const commands=createStudioCommands({transport,read:()=>({document:{revision:4},buildId:'new'}),publish,locked:()=>locked});
 await commands.batch([{type:'edit',instanceId:'one',parameter:'x',value:2}],{expectedRevision:1,expectedBuildId:'old'});
 expect(JSON.parse(fetcher.mock.calls[0][1]!.body as string)).toMatchObject({expectedRevision:1,expectedBuildId:'old',origin:'studio'});expect(publish).toHaveBeenCalledOnce();
 locked=true;await expect(commands.batch([])).rejects.toThrow(/locked/);expect(fetcher).toHaveBeenCalledOnce();
});
it('serializes rapid local edits through acknowledged revisions while flush waits for queued work',async()=>{
 let state={document:{revision:1},buildId:'a'};const received:number[]=[],release:Array<()=>void>=[];
 const transport=createStudioTransport('/api',(async(_url,init)=>{
  received.push(JSON.parse(init!.body as string).expectedRevision);
  await new Promise<void>(resolve=>release.push(resolve));
  return json({document:{revision:received.at(-1)!+1},buildId:'a'});
 }) as typeof fetch);
 const commands=createStudioCommands({transport,read:()=>state,publish:async next=>{state=next;},locked:()=>false});
 const a=commands.batch([]),b=commands.batch([]);let flushed=false;const flush=transport.flush().then(()=>{flushed=true;});
 await vi.waitFor(()=>expect(received).toEqual([1]));expect(flushed).toBe(false);
 release[0]();await a;await vi.waitFor(()=>expect(received).toEqual([1,2]));expect(flushed).toBe(false);
 release[1]();await b;await flush;expect(state.document.revision).toBe(3);expect(flushed).toBe(true);
});
it('rebases a queued explicit edit captured at the current local revision',async()=>{
 let state={document:{revision:1},buildId:'a'};const received:number[]=[],release:Array<()=>void>=[];
 const transport=createStudioTransport('/api',(async(_url,init)=>{
  received.push(JSON.parse(init!.body as string).expectedRevision);
  await new Promise<void>(resolve=>release.push(resolve));
  return json({document:{revision:received.at(-1)!+1},buildId:'a'});
 }) as typeof fetch);
 const publish=vi.fn(async(next)=>{state=next;});
 const commands=createStudioCommands({transport,read:()=>state,publish,locked:()=>false});
 const a=commands.batch([],{expectedRevision:1,expectedBuildId:'a'});
 const b=commands.batch([],{expectedRevision:1,expectedBuildId:'a'});
 await vi.waitFor(()=>expect(received).toEqual([1]));
 release[0]();await a;
 await vi.waitFor(()=>expect(received).toEqual([1,2]));
 release[1]();await b;
 expect(publish).toHaveBeenCalledTimes(2);expect(state.document.revision).toBe(3);
});
it('never rebases queued edits over external changes or continues after an uncertain write failure',async()=>{
 let state={document:{revision:1},buildId:'a'},finish!:(response:Response)=>void;
 const fetcher=vi.fn(async()=>await new Promise<Response>(resolve=>{finish=resolve;}));
 const transport=createStudioTransport('/api',fetcher as typeof fetch);
 const commands=createStudioCommands({transport,read:()=>state,publish:async next=>{state={...next,document:{revision:next.document.revision+1}};},locked:()=>false});
 const a=commands.batch([]),b=commands.batch([]);const rejected=expect(b).rejects.toThrow(/outside/);
 await vi.waitFor(()=>expect(fetcher).toHaveBeenCalledOnce());finish(json({document:{revision:2},buildId:'a'}));await a;await rejected;expect(fetcher).toHaveBeenCalledOnce();
 const c=commands.batch([]),d=commands.batch([]);const failedC=expect(c).rejects.toThrow(/unreadable|not readable/),failedD=expect(d).rejects.toThrow(/unreadable|not readable/);
 await vi.waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(2));finish(new Response('not json'));await failedC;await failedD;expect(fetcher).toHaveBeenCalledTimes(2);
});

it('tracks native audio, marker and retime writes in a non-HTTP project session',async()=>{
 for(const route of ['audio','markers','time-remap','time-remap/stretch','time-remap/retime']){
  let finish!:(value:unknown)=>void;
  const transport=createOperationTransport(async<T>()=>new Promise<T>(resolve=>{finish=value=>resolve(value as T);}));
  const pending=transport.request(route,{});expect(transport.read()).toMatchObject({phase:'saving',pending:1});await Promise.resolve();
  let flushed=false;const flush=transport.flush().then(()=>{flushed=true;});expect(flushed).toBe(false);
  finish({document:{revision:7}});await pending;await flush;expect(transport.read()).toMatchObject({phase:'saved',pending:0,savedRevision:7});transport.close();
 }
});
it('delivers occurrence receipts before publishing the committed document',async()=>{
 const keyframeOccurrences=[{instanceId:'one',parameter:'x',keyframeId:'key',occurrenceTime:1.5}];
 const result={document:{revision:2},buildId:'a',keyframeOccurrences};
 const transport=createStudioTransport('/api',(async()=>json(result)) as typeof fetch);
 const order:string[]=[];
 const commands=createStudioCommands({transport,read:()=>({document:{revision:1},buildId:'a'}),locked:()=>false,
  beforePublish:(_next,edit)=>{expect(edit.keyframeOccurrences).toEqual(keyframeOccurrences);order.push('receipt');},
  publish:async()=>{order.push('publish');}});
 await commands.mutate('keyframes/selection',{operation:'move',delta:1});
 expect(order).toEqual(['receipt','publish']);
});
