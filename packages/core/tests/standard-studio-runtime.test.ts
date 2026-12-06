// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import type {StandardState} from '../src/standard/viewport.js';
import {createSandboxedStandardPreview} from '../src/standard/preview-client.js';
import {readPreviewReply,readStandardAudioDeclarations,standardStudioProtocol} from '../src/standard/preview-protocol.js';
import {mountStandardStudioRuntime} from '../src/standard/studio-runtime.js';

const mocks=vi.hoisted(()=>({prepare:vi.fn(),dispose:vi.fn(),mount:vi.fn()}));
vi.mock('../src/standard/scene.js',()=>({mountScene:(...args:any[])=>{mocks.mount(...args);return Promise.resolve({prepareFrame:mocks.prepare,dispose:mocks.dispose});}}));
const config={version:3,projectType:'standard',runtimeVersion:1,entry:'scene.js',width:320,height:180,duration:4,fps:60} as const;
const state:StandardState={projectType:'standard',schema:config,buildId:'b',generation:'1',styles:[],sourceCurrent:true,document:{revision:1,settings:config,audio:[]}};
const runtimeBase='https://preview.example/studio/token/';
const frame=(id:number,time:number,epoch=1)=>({id,time,epoch,revision:1,buildId:'b',generation:'1'});
afterEach(()=>{window.dispatchEvent(new Event('pagehide'));vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();document.body.replaceChildren();});

function client(){
 vi.useFakeTimers();const ports:any[]=[];
 class Port{onmessage:any;messages:any[]=[];postMessage(data:any){this.messages.push(data)}close=vi.fn();}
 vi.stubGlobal('MessageChannel',class{port1=new Port();port2=new Port();constructor(){ports.push(this)}});
 const presented=vi.fn(),failed=vi.fn(),declared=vi.fn();
 const preview=createSandboxedStandardPreview(document.body,runtimeBase+'studio/runtime.html',state,{presented,failed,declared},{runtimeBase});
 const connect=vi.spyOn(preview.element.contentWindow!,'postMessage').mockImplementation(()=>{});
 const ready=(data:Record<string,unknown>={},init:Partial<MessageEventInit>={})=>window.dispatchEvent(new MessageEvent('message',{source:preview.element.contentWindow,origin:'null',data:{protocol:standardStudioProtocol,type:'ready',buildId:'b',audio:[],...data},...init}));
 return {preview,presented,failed,declared,connect,ready,port:ports[0].port1};
}

it('loads the runtime page in an opaque-origin sandbox and connects only its own window',()=>{
 const f=client();
 expect(f.preview.element.getAttribute('sandbox')).toBe('allow-scripts');
 expect((f.preview.element as HTMLIFrameElement).src).toBe(runtimeBase+'studio/runtime.html');
 // Another window, a real origin or another protocol cannot connect.
 f.ready({},{source:window});f.ready({},{origin:'https://preview.example'});f.ready({protocol:'mh-standard-preview-v1'});
 expect(f.connect).not.toHaveBeenCalled();
 f.ready({audio:[{src:runtimeBase+'assets/music.mp3',start:1,loop:true}]});
 expect(f.declared).toHaveBeenCalledWith([{src:runtimeBase+'assets/music.mp3',start:1,loop:true}]);
 expect(f.connect).toHaveBeenCalledWith(expect.objectContaining({protocol:standardStudioProtocol,type:'connect',generation:'1',revision:1}),'*',expect.any(Array));
 f.ready();expect(f.connect).toHaveBeenCalledOnce();
 expect(f.failed).not.toHaveBeenCalled();
});

it('fails a runtime of another build or with audio outside its directory',()=>{
 const other=client();other.ready({buildId:'other'});
 expect(other.failed).toHaveBeenCalledWith(expect.objectContaining({message:'The template runtime belongs to a different build'}));
 expect(other.connect).not.toHaveBeenCalled();
 for(const src of ['https://elsewhere.example/a.mp3','https://preview.example/studio/other/a.mp3','../other/a.mp3']){
  const f=client();f.ready({audio:[{src}]});
  expect(f.failed).toHaveBeenCalledOnce();expect(f.declared).not.toHaveBeenCalled();expect(f.connect).not.toHaveBeenCalled();
 }
});

it('drops malformed or foreign replies and presents only its own receipts',()=>{
 const f=client();f.ready();f.preview.setTarget({time:0,epoch:1,revision:1});
 expect(f.port.messages).toEqual([{type:'target',target:frame(1,0)}]);
 for(const data of [null,'frame',{type:'frame',frame:frame(1,0)},{type:'frame',presented:'yes',frame:frame(1,0)},{type:'frame',presented:true,frame:{...frame(1,0),buildId:1}},{type:'frame',presented:true,frame:{...frame(1,0),generation:'2'}},{type:'error',frame:frame(1,0),message:{}}])f.port.onmessage({data});
 expect(f.presented).not.toHaveBeenCalled();expect(f.failed).not.toHaveBeenCalled();
 f.port.onmessage({data:{type:'frame',presented:true,frame:frame(1,0)}});
 expect(f.presented).toHaveBeenCalledWith(frame(1,0));
 f.preview.setTarget({time:1,epoch:1,revision:1});
 f.port.onmessage({data:{type:'error',frame:frame(2,1),message:'x'.repeat(10000)}});
 expect(f.failed.mock.calls[0][0].message).toHaveLength(4096);
});

it('validates audio declaration fields and keeps sources under the runtime base',()=>{
 expect(readStandardAudioDeclarations([{src:'assets/a.mp3',volume:-3,stream:1,muted:false,referenceId:'r'}],runtimeBase))
  .toEqual([{src:runtimeBase+'assets/a.mp3',volume:-3,stream:1,muted:false,referenceId:'r'}]);
 for(const value of [undefined,{},Array(65).fill({src:'a.mp3'}),[null],[{src:1}],[{src:'a.mp3',start:'1'}],[{src:'a.mp3',start:Infinity}],[{src:'a.mp3',stream:-1}],[{src:'a.mp3',loop:1}],[{src:'https://user:pw@preview.example/studio/token/a.mp3'}]])
  expect(()=>readStandardAudioDeclarations(value,runtimeBase)).toThrow();
 expect(()=>readStandardAudioDeclarations([],'https://preview.example/studio/token')).toThrow('directory');
 expect(readPreviewReply({type:'frame',presented:true,frame:{...frame(1,0),extra:'dropped'}})).toEqual({type:'frame',presented:true,frame:frame(1,0)});
});

function runtime(audio=[{src:'../assets/a.mp3',start:2}]){
 vi.useFakeTimers();document.body.innerHTML='<div id="root"></div>';
 mocks.prepare.mockReset().mockResolvedValue(undefined);mocks.dispose.mockReset().mockResolvedValue(undefined);mocks.mount.mockClear();
 const ready=vi.spyOn(window.parent,'postMessage').mockImplementation(()=>{});
 mountStandardStudioRuntime({config,buildId:'b',createScene:vi.fn() as any,audio});
 const replies:any[]=[];const port={onmessage:undefined as any,postMessage:(data:any)=>replies.push(data),start(){},close:vi.fn()};
 const connect=(data:Record<string,unknown>={},init:Partial<MessageEventInit>={})=>{
  const event=new MessageEvent('message',{source:window.parent,origin:'https://motionharness.top',data:{protocol:standardStudioProtocol,type:'connect',generation:'1',revision:1,styles:[],...data},...init});
  Object.defineProperty(event,'ports',{value:[port]});window.dispatchEvent(event);
 };
 return {ready,replies,port,connect,target:(value:any)=>port.onmessage({data:{type:'target',target:value}})};
}

it('announces its build and absolute audio sources, then serves frames to its parent only',async()=>{
 const r=runtime();
 expect(r.ready).toHaveBeenCalledWith({protocol:standardStudioProtocol,type:'ready',buildId:'b',audio:[{src:new URL('../assets/a.mp3',location.href).href,start:2}]},'*');
 const other=document.createElement('iframe');document.body.append(other);r.connect({},{source:other.contentWindow});r.connect({protocol:'mh-standard-preview-v1'});r.connect({drawingPixelRatio:0});r.connect({drawingPixelRatio:9});r.connect({revision:-1});
 expect(r.port.onmessage).toBeUndefined();expect(mocks.mount).not.toHaveBeenCalled();
 r.connect({drawingPixelRatio:2});
 expect(mocks.mount).toHaveBeenCalledOnce();expect(mocks.mount.mock.calls[0][2]).toBe(2);
 r.target({...frame(1,1),buildId:'other'});r.target({...frame(1,1),generation:'2'});r.target(frame(1,9));
 await vi.advanceTimersByTimeAsync(0);expect(mocks.prepare).not.toHaveBeenCalled();
 r.target(frame(2,1.5));await vi.advanceTimersByTimeAsync(0);
 expect(mocks.prepare).toHaveBeenCalledWith(1.5);
 expect(r.replies).toEqual([{type:'frame',presented:true,frame:frame(2,1.5)}]);
 mocks.prepare.mockRejectedValueOnce(new Error('author failure'));r.target(frame(3,2));await vi.advanceTimersByTimeAsync(0);
 expect(r.replies.at(-1)).toEqual({type:'error',frame:frame(3,2),message:'author failure'});
 r.port.onmessage({data:{type:'dispose'}});await vi.advanceTimersByTimeAsync(0);
 expect(r.port.close).toHaveBeenCalledOnce();expect(mocks.dispose).toHaveBeenCalledOnce();
});
