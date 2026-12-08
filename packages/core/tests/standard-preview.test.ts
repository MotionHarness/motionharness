// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import type {StandardState} from '../src/standard/viewport.js';
import {mountStandardPreview} from '../src/standard/preview-host.js';
import {createStandardPreview} from '../src/standard/preview-client.js';
import {previewProtocol} from '../src/standard/preview-protocol.js';
import {startMetrics,stopMetrics,getMetricSession} from '../src/performance.js';
const mocks=vi.hoisted(()=>({prepare:vi.fn(),dispose:vi.fn(),viewport:vi.fn()}));
vi.mock('../src/standard/viewport.js',()=>({createStandardViewport:(...args:any[])=>{mocks.viewport(...args);return {prepareFrame:mocks.prepare,dispose:mocks.dispose};}}));
const config={version:3,projectType:'standard',runtimeVersion:1,entry:'scene.js',width:320,height:180,duration:4,fps:60} as const;
const state:StandardState={projectType:'standard',schema:config,buildId:'b',generation:'1',styles:[],sourceCurrent:true,document:{revision:1,settings:config,audio:[]}};
const frame=(id:number,time:number,epoch=1)=>({id,time,epoch,revision:1,buildId:'b',generation:'1'});
afterEach(()=>{const metrics=getMetricSession();if(metrics)stopMetrics(metrics);window.dispatchEvent(new Event('pagehide'));vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();document.head.replaceChildren();document.body.replaceChildren();});
function host(origin='http://127.0.0.1:5000',doubleBuffered=false,drawingPixelRatio?:number){
 vi.useFakeTimers();document.head.innerHTML='<meta name="mh-base" content="/s/token"><meta name="mh-parent-origin" content="http://127.0.0.1:5000">';document.body.innerHTML='<div id="root"></div>';
 mocks.prepare.mockReset().mockImplementation(async(_time:number,current:()=>boolean)=>current());mocks.dispose.mockReset().mockResolvedValue(undefined);mocks.viewport.mockClear();
 vi.spyOn(window.parent,'postMessage').mockImplementation(()=>{});
 const replies:any[]=[];const port={onmessage:undefined as any,postMessage:(data:any)=>replies.push(data),start(){},close:vi.fn()};
 mountStandardPreview({config,buildId:'b'});
 const event=new MessageEvent('message',{source:window.parent,origin,data:{protocol:previewProtocol,type:'connect',generation:'1',revision:1,styles:[],doubleBuffered,drawingPixelRatio}});
 Object.defineProperty(event,'ports',{value:[port]});window.dispatchEvent(event);
 return {replies,port,target:(value:any)=>port.onmessage({data:{type:'target',target:value}})};
}
it.each([false,true])('forwards the selected buffering policy through the client handshake and host (%s)',doubleBuffered=>{
 host('http://127.0.0.1:5000',doubleBuffered);
 expect(mocks.viewport.mock.calls[0][4]).toBe(doubleBuffered);
 const f=clientFixture({doubleBuffered}),connect=vi.spyOn(f.client.element.contentWindow!,'postMessage').mockImplementation(()=>{});f.ready();
 expect(connect).toHaveBeenCalledWith(expect.objectContaining({doubleBuffered}),'http://localhost:5000',expect.any(Array));
 void f.client.dispose();
});
it('does not add a frame-rate limit to the original serialized frame preparation',async()=>{
 const h=host();for(let id=1;id<=30;id++){h.target(frame(id,id/10,id));await vi.advanceTimersByTimeAsync(0);}
 expect(mocks.prepare).toHaveBeenCalledTimes(30);expect(h.replies.at(-1)).toMatchObject({type:'frame',presented:true,frame:{time:3}});
});
it('rejects an in-flight old epoch and ignores late or foreign targets',async()=>{
 const h=host();let finish!:()=>void;const barrier=new Promise<void>(r=>finish=r);
 mocks.prepare.mockImplementation(async(time:number,current:()=>boolean)=>{if(time===1)await barrier;return current();});
 h.target(frame(1,1));await vi.advanceTimersByTimeAsync(0);h.target(frame(2,2.125,2));h.target(frame(1,3,1));h.target({...frame(3,3,2),generation:'old'});
 finish();await vi.advanceTimersByTimeAsync(0);
 expect(h.replies).toMatchObject([{type:'frame',presented:false,frame:{time:1}},{type:'frame',presented:true,frame:{time:2.125}}]);
 expect(mocks.prepare.mock.calls.map(args=>args[0])).toEqual([1,2.125]);
});
it('presents completed playback frames while coalescing newer targets in the same epoch',async()=>{
 const h=host();let finish!:()=>void;const barrier=new Promise<void>(resolve=>finish=resolve);
 mocks.prepare.mockImplementation(async(time:number,current:()=>boolean)=>{if(time===1)await barrier;return current();});
 h.target(frame(1,1));await vi.advanceTimersByTimeAsync(0);
 h.target(frame(2,2));h.target(frame(3,3));
 expect(mocks.prepare.mock.calls.map(args=>args[0])).toEqual([1]);
 finish();await vi.advanceTimersByTimeAsync(0);
 expect(mocks.prepare.mock.calls.map(args=>args[0])).toEqual([1,3]);
 expect(h.replies).toMatchObject([{type:'frame',presented:true,frame:{id:1,time:1}},{type:'frame',presented:true,frame:{id:3,time:3}}]);
});
it('invalidates running and queued work during a lock and resumes the next epoch',async()=>{
 const h=host();let finish!:()=>void;const barrier=new Promise<void>(resolve=>finish=resolve);
 mocks.prepare.mockImplementation(async(time:number,current:()=>boolean)=>{if(time===1)await barrier;return current();});
 h.target(frame(1,1));await vi.advanceTimersByTimeAsync(0);h.target(frame(2,2));
 h.port.onmessage({data:{type:'invalidate',epoch:2}});
 finish();await vi.advanceTimersByTimeAsync(0);
 expect(mocks.prepare.mock.calls.map(args=>args[0])).toEqual([1]);
 expect(h.replies).toMatchObject([{type:'frame',presented:false,frame:{id:1}}]);
 h.target(frame(3,3,2));await vi.advanceTimersByTimeAsync(0);
 expect(mocks.prepare.mock.calls.map(args=>args[0])).toEqual([1,3]);
 expect(h.replies.at(-1)).toMatchObject({type:'frame',presented:true,frame:{id:3,time:3,epoch:2}});
});
it('does not rate-limit exact navigation or playback targets',async()=>{
 const h=host();for(const [index,time]of[1.125,1.125+1/60,1.125,1.2].entries()){h.target(frame(index+1,time,index+1));await vi.advanceTimersByTimeAsync(0);expect(h.replies.at(-1).frame.time).toBe(time);}
 expect(mocks.prepare).toHaveBeenCalledTimes(4);
});
it('does not attach an unexpected parent and stops pending work on disposal',async()=>{
 const rejected=host('http://elsewhere.invalid');expect(rejected.port.onmessage).toBeUndefined();window.dispatchEvent(new Event('pagehide'));
 const h=host();let finish!:()=>void;const barrier=new Promise<void>(r=>finish=r);mocks.prepare.mockImplementation(async(_time:number,current:()=>boolean)=>{await barrier;return current();});h.target(frame(1,0));await vi.advanceTimersByTimeAsync(0);h.target(frame(2,1));h.port.onmessage({data:{type:'dispose'}});finish();await vi.advanceTimersByTimeAsync(100);
 expect(mocks.prepare).toHaveBeenCalledTimes(1);expect(mocks.dispose).toHaveBeenCalledOnce();expect(h.port.close).toHaveBeenCalledOnce();
});
it('connects only the expected cross-site window, forwards scheduled targets and drops stale receipts',async()=>{
 vi.useFakeTimers();const ports:any[]=[];
 class Port{onmessage:any;messages:any[]=[];postMessage(data:any){this.messages.push(data)}close=vi.fn();}
 vi.stubGlobal('MessageChannel',class{port1=new Port();port2=new Port();constructor(){ports.push(this)}});
 const container=document.createElement('div');document.body.append(container);const presented=vi.fn(),failed=vi.fn();
 const client=createStandardPreview(container,'http://127.0.0.1:5000/s/token',state,{presented,failed});
 expect(client.element.src).toBe('http://localhost:5000/s/token/preview/1');
 const connect=vi.spyOn(client.element.contentWindow!,'postMessage').mockImplementation(()=>{});
 const ready=(origin:string,source:Window|null=client.element.contentWindow)=>window.dispatchEvent(new MessageEvent('message',{origin,source,data:{protocol:previewProtocol,type:'ready'}}));
 client.setTarget({time:1,epoch:1,revision:1});ready('http://attacker.invalid');ready('http://localhost:5000',window);
 expect(connect).not.toHaveBeenCalled();ready('http://localhost:5000');expect(connect).toHaveBeenCalledOnce();
 const port=ports[0].port1;expect(port.messages).toHaveLength(1);client.setTarget({time:1,epoch:1,revision:1});expect(port.messages).toHaveLength(1);
 client.setTarget({time:2.125,epoch:2,revision:1});
 const receive=(value:any)=>port.onmessage({data:{type:'frame',presented:true,frame:value}});
 receive(frame(1,1,1));expect(presented).not.toHaveBeenCalled();receive(frame(3,2.125,2));receive(frame(2,1,2));
 expect(presented).toHaveBeenCalledOnce();await client.dispose();await vi.advanceTimersByTimeAsync(60001);expect(failed).not.toHaveBeenCalled();expect(client.element.isConnected).toBe(false);
});
it('reports a disconnected preview without extending its deadline on every mouse move',async()=>{
 vi.useFakeTimers();vi.stubGlobal('MessageChannel',class{port1={onmessage:null,postMessage(){},close(){}};port2={close(){}};});
 const failed=vi.fn(),client=createStandardPreview(document.body,'http://127.0.0.1:5000/s/token',state,{presented(){},failed});
 await vi.advanceTimersByTimeAsync(30000);expect(failed).toHaveBeenCalledOnce();await client.dispose();
});

function clientFixture(options:{doubleBuffered?:boolean;drawingPixelRatio?:number}={}){
 vi.useFakeTimers();const ports:any[]=[];
 class Port{onmessage:any;messages:any[]=[];postMessage(data:any){this.messages.push(data)}close=vi.fn();}
 vi.stubGlobal('MessageChannel',class{port1=new Port();port2=new Port();constructor(){ports.push(this)}});
 const presented=vi.fn(),failed=vi.fn();
 const client=createStandardPreview(document.body,'http://127.0.0.1:5000/s/token',state,{presented,failed},options);
 const connect=vi.spyOn(client.element.contentWindow!,'postMessage').mockImplementation(()=>{});
 const ready=()=>window.dispatchEvent(new MessageEvent('message',{source:client.element.contentWindow,origin:'http://localhost:5000',data:{protocol:previewProtocol,type:'ready'}}));
 return {client,presented,failed,connect,ready,port:ports[0].port1};
}
it.each([1,.5,.25])('forwards drawing density without changing logical scene dimensions (%s)',drawingPixelRatio=>{
 host('http://127.0.0.1:5000',false,drawingPixelRatio);expect(mocks.viewport.mock.calls[0][5]).toBe(drawingPixelRatio);
 expect(mocks.viewport.mock.calls[0][2].document.settings).toEqual(config);
 const f=clientFixture({drawingPixelRatio});f.ready();
 expect(f.connect).toHaveBeenCalledWith(expect.objectContaining({drawingPixelRatio}),'http://localhost:5000',expect.any(Array));
 void f.client.dispose();
});
it.each([0,-1,NaN,Infinity])('rejects invalid preview density before allocating a scene (%s)',drawingPixelRatio=>{
 expect(()=>clientFixture({drawingPixelRatio})).toThrow('Drawing pixel ratio must be positive');
 const h=host('http://127.0.0.1:5000',false,drawingPixelRatio);expect(h.port.onmessage).toBeUndefined();
});
it('coalesces playback targets before sending across the process boundary',async()=>{
 const f=clientFixture();f.ready();f.client.setTarget({time:0,epoch:1,revision:1});
 for(let id=2;id<=121;id++)f.client.setTarget({time:(id-1)/60,epoch:1,revision:1});
 expect(f.port.messages).toEqual([{type:'target',target:frame(1,0)}]);
 f.port.onmessage({data:{type:'frame',presented:true,frame:frame(1,0)}});
 expect(f.port.messages).toEqual([{type:'target',target:frame(1,0)},{type:'target',target:frame(121,2)}]);
 f.port.onmessage({data:{type:'frame',presented:true,frame:frame(121,2)}});
 expect(f.presented.mock.calls.map(([value])=>value.time)).toEqual([0,2]);
 expect(f.failed).not.toHaveBeenCalled();await f.client.dispose();
});
it.each(['frame','error'])('settles an obsolete %s before sending the latest seek',async type=>{
 const f=clientFixture();f.ready();f.client.setTarget({time:1,epoch:1,revision:1});
 f.client.setTarget({time:2,epoch:1,revision:1});f.client.setTarget({time:3,epoch:2,revision:1});
 expect(f.port.messages).toHaveLength(1);
 f.port.onmessage({data:{type,presented:true,message:'obsolete scene failure',frame:frame(1,1)}});
 expect(f.presented).not.toHaveBeenCalled();expect(f.failed).not.toHaveBeenCalled();
 expect(f.port.messages.at(-1)).toEqual({type:'target',target:frame(3,3,2)});
 f.port.onmessage({data:{type:'frame',presented:true,frame:frame(3,3,2)}});
 expect(f.presented).toHaveBeenCalledOnce();await f.client.dispose();
});
it('retains the outstanding request through invalidation and discards its unsent target',async()=>{
 const f=clientFixture();f.ready();f.client.setTarget({time:1,epoch:1,revision:1});
 f.client.setTarget({time:2,epoch:1,revision:1});f.client.invalidate(2);
 f.client.setTarget({time:3,epoch:2,revision:1});
 expect(f.port.messages).toEqual([{type:'target',target:frame(1,1)},{type:'invalidate',epoch:2}]);
 f.port.onmessage({data:{type:'frame',presented:false,frame:frame(1,1)}});
 expect(f.port.messages.at(-1)).toEqual({type:'target',target:frame(3,3,2)});
 expect(f.presented).not.toHaveBeenCalled();await f.client.dispose();
});
it('does not release the active request for a duplicate or never-sent receipt',async()=>{
 const f=clientFixture();f.ready();f.client.setTarget({time:1,epoch:1,revision:1});f.client.setTarget({time:2,epoch:1,revision:1});
 const receive=(value:unknown)=>f.port.onmessage({data:{type:'frame',presented:true,frame:value}});
 receive(frame(2,2));expect(f.presented).not.toHaveBeenCalled();expect(f.port.messages).toHaveLength(1);
 receive(frame(1,1));expect(f.port.messages).toHaveLength(2);
 f.client.setTarget({time:3,epoch:1,revision:1});receive(frame(1,1));expect(f.port.messages).toHaveLength(2);
 receive(frame(2,2));expect(f.port.messages.at(-1)).toEqual({type:'target',target:frame(3,3)});
 await f.client.dispose();
});
it('times out a new target waiting behind invalidated silent work',async()=>{
 const f=clientFixture();f.ready();f.client.setTarget({time:1,epoch:1,revision:1});f.client.invalidate(2);
 await vi.advanceTimersByTimeAsync(60000);expect(f.failed).not.toHaveBeenCalled();
 f.client.setTarget({time:3,epoch:2,revision:1});await vi.advanceTimersByTimeAsync(60000);
 expect(f.failed).toHaveBeenCalledOnce();expect(f.port.messages.filter((value:any)=>value.type==='target')).toHaveLength(1);
 await f.client.dispose();
});
it('settles an older document revision without publishing it or blocking the new revision',async()=>{
 const f=clientFixture();f.ready();f.client.setTarget({time:1,epoch:1,revision:1});
 f.client.setTarget({time:2,epoch:1,revision:2});
 f.port.onmessage({data:{type:'error',message:'old revision failed',frame:frame(1,1)}});
 expect(f.failed).not.toHaveBeenCalled();expect(f.presented).not.toHaveBeenCalled();
 expect(f.port.messages.at(-1)).toEqual({type:'target',target:{...frame(2,2),revision:2}});
 f.port.onmessage({data:{type:'frame',presented:true,frame:{...frame(2,2),revision:2}}});
 expect(f.presented).toHaveBeenCalledWith({...frame(2,2),revision:2});await f.client.dispose();
});
it('seals a current frame failure without sending its pending playback target',async()=>{
 const f=clientFixture();f.ready();f.client.setTarget({time:1,epoch:1,revision:1});f.client.setTarget({time:2,epoch:1,revision:1});
 f.port.onmessage({data:{type:'error',message:'scene failed',frame:frame(1,1)}});
 expect(f.failed).toHaveBeenCalledOnce();expect(f.failed.mock.calls[0][0].message).toBe('scene failed');
 expect(f.port.messages).toHaveLength(1);f.client.setTarget({time:3,epoch:1,revision:1});
 expect(f.port.messages).toHaveLength(1);await f.client.dispose();
});
it('retires unsent diagnostic waits as targets are superseded',async()=>{
 vi.stubGlobal('__MH_PERF__',true);const f=clientFixture(),metrics=startMetrics();f.ready();
 for(let id=1;id<=120;id++)f.client.setTarget({time:id/60,epoch:1,revision:1});
 expect(f.port.messages).toHaveLength(1);
 expect(metrics.stages.get('preview.cancelled-wait')?.count).toBe(118);
 await f.client.dispose();expect(metrics.stages.get('preview.cancelled-wait')?.count).toBe(120);
});
it('records accepted Standard frame receipts and separates superseded requests from frame round trips',async()=>{
 vi.stubGlobal('__MH_PERF__',true);const f=clientFixture(),metrics=startMetrics();
 let now=0;vi.spyOn(performance,'now').mockImplementation(()=>now);
 f.ready();f.client.setTarget({time:1,epoch:1,revision:1});
 now=2;f.client.setTarget({time:2,epoch:2,revision:1});
 now=4;f.port.onmessage({data:{type:'frame',presented:true,frame:frame(1,1)}});
 expect(metrics.commits).toHaveLength(0);
 now=10;f.port.onmessage({data:{type:'frame',presented:true,frame:frame(2,2,2)}});
 expect(metrics.commits).toHaveLength(1);expect(metrics.ready).toHaveLength(1);
 expect(metrics.stages.get('standard.frame-wait')?.totalMs).toBe(8);
 expect(metrics.stages.get('preview.cancelled-wait')?.count).toBe(1);
 f.port.onmessage({data:{type:'frame',presented:true,frame:frame(2,2,2)}});
 expect(metrics.ready).toHaveLength(1);await f.client.dispose();
});
it('does not collect Standard frame diagnostics when the build flag is disabled',async()=>{
 vi.stubGlobal('__MH_PERF__',false);const f=clientFixture(),metrics=startMetrics();f.ready();
 f.client.setTarget({time:1,epoch:1,revision:1});f.port.onmessage({data:{type:'frame',presented:true,frame:frame(1,1)}});
 expect(metrics.stages.size).toBe(0);expect(metrics.ready).toHaveLength(0);await f.client.dispose();
});
it('fences diagnostic sessions and retires pending waits on invalidation and failure',async()=>{
 vi.stubGlobal('__MH_PERF__',true);const f=clientFixture(),old=startMetrics();f.ready();
 f.client.setTarget({time:1,epoch:1,revision:1});stopMetrics(old);const current=startMetrics();
 f.port.onmessage({data:{type:'frame',presented:true,frame:frame(1,1)}});
 expect(current.stages.size).toBe(0);
 f.client.setTarget({time:2,epoch:2,revision:1});f.client.invalidate(3);
 expect(current.stages.get('preview.cancelled-wait')?.count).toBe(1);
 f.client.setTarget({time:3,epoch:3,revision:1});
 f.port.onmessage({data:{type:'frame',presented:false,frame:frame(2,2,2)}});
 f.port.onmessage({data:{type:'error',message:'scene failure',frame:frame(3,3,3)}});
 expect(current.stages.get('preview.failed-wait')?.count).toBe(1);expect(f.failed).toHaveBeenCalledOnce();
 await f.client.dispose();
});
it('seals an initialization failure so a late ready cannot revive the failed host',async()=>{
 const f=clientFixture();f.client.setTarget({time:1,epoch:1,revision:1});
 await vi.advanceTimersByTimeAsync(30000);expect(f.failed).toHaveBeenCalledOnce();
 f.ready();expect(f.connect).not.toHaveBeenCalled();
 await vi.advanceTimersByTimeAsync(60000);expect(f.failed).toHaveBeenCalledOnce();
 await f.client.dispose();
});
it('times out a silent connected host despite new targets and rejects its late receipt',async()=>{
 const f=clientFixture();f.ready();f.client.setTarget({time:1,epoch:1,revision:1});
 await vi.advanceTimersByTimeAsync(30000);f.client.setTarget({time:2,epoch:1,revision:1});
 await vi.advanceTimersByTimeAsync(30000);expect(f.failed).toHaveBeenCalledOnce();
 f.port.onmessage({data:{type:'frame',presented:true,frame:frame(2,2)}});
 expect(f.presented).not.toHaveBeenCalled();
 f.client.setTarget({time:3,epoch:1,revision:1});await vi.advanceTimersByTimeAsync(60000);
 expect(f.failed).toHaveBeenCalledOnce();expect(f.port.messages).toHaveLength(1);
 expect(f.client.element.isConnected).toBe(true);await f.client.dispose();
});
it('accepts cross-subdomain, single-origin, and https preview origins while rejecting scheme mismatches',async()=>{
 vi.stubGlobal('MessageChannel',class{port1={onmessage:null,postMessage(){},close(){}};port2={close(){}};});
 const dual=createStandardPreview(document.body,'https://mh.example.test/s/token',state,{presented(){},failed(){}},{previewOrigin:'https://preview.example.test'});
 expect(dual.element.src).toBe('https://preview.example.test/s/token/preview/1');
 await dual.dispose();
 const single=createStandardPreview(document.body,'https://mh.example.test/s/token',state,{presented(){},failed(){}},{previewOrigin:'https://mh.example.test'});
 expect(single.element.src).toBe('https://mh.example.test/s/token/preview/1');
 await single.dispose();
 expect(()=>createStandardPreview(document.body,'https://mh.example.test/s/token',state,{presented(){},failed(){}},{previewOrigin:'http://preview.example.test'})).toThrow('Invalid Standard preview origin');
 expect(()=>createStandardPreview(document.body,'https://mh.example.test/s/token',state,{presented(){},failed(){}},{previewOrigin:'https://preview.example.test/extra'})).toThrow('Invalid Standard preview origin');
});
