// @vitest-environment jsdom
import type {CanvasFrameContext} from "@motionharness/sdk";
import {afterEach,expect,it,vi} from 'vitest';import {createCompositionFrameScope} from '../src/composition/frames.js';
afterEach(()=>{vi.restoreAllMocks();document.body.innerHTML='';});
function fixture(){vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockImplementation((()=>({reset(){},scale(){},clearRect(){},drawImage(){}})) as any);const root=document.createElement('div'),a=document.createElement('canvas'),b=document.createElement('canvas');root.append(a,b);document.body.append(root);const frames=createCompositionFrameScope();frames.bindRoot!(root,{time:0,token:{}});return {root,a,b,frames};}
it('rejects feedback and cross-Scene sources before rasterization',async()=>{
 const {root,a,frames}=fixture(),controller=new AbortController(),session=frames.canvas(a,'2d',10,10);
 await expect(session.draw(0,async({texture}:CanvasFrameContext<CanvasRenderingContext2D>)=>{await texture(root);},controller.signal)).rejects.toThrow(/feedback/);
 const foreign=document.createElement('div');document.body.append(foreign);await expect(session.draw(0,async({texture}:CanvasFrameContext<CanvasRenderingContext2D>)=>{await texture(foreign);},controller.signal)).rejects.toThrow(/current Scene/);await frames.dispose();
});
it('detects cyclic producer dependencies without waiting for a timeout',async()=>{
 const {a,b,frames}=fixture(),signal=new AbortController().signal,one=frames.canvas(a,'2d',10,10),two=frames.canvas(b,'2d',10,10);
 const first=one.draw(0,async({texture}:CanvasFrameContext<CanvasRenderingContext2D>)=>{await texture(b);},signal),second=two.draw(0,async({texture}:CanvasFrameContext<CanvasRenderingContext2D>)=>{await texture(a);},signal);frames.track(first,signal,a);frames.track(second,signal,b);
 await expect(first).rejects.toThrow(/cycle/);await expect(second).rejects.toThrow(/cycle/);await expect(frames.wait()).rejects.toThrow(/cycle/);await frames.dispose();
});
it('cancels a texture dependency wait and can release the Scene afterward',async()=>{
 const {root,a,b,frames}=fixture(),control=new AbortController();let release!:()=>void;const work=new Promise<void>(resolve=>{release=resolve;});frames.track(work,undefined,b);
 let entered!:()=>void;const started=new Promise<void>(resolve=>{entered=resolve;});
 const session=frames.canvas(a,'2d',10,10),waiting=session.draw(0,async({texture}:CanvasFrameContext<CanvasRenderingContext2D>)=>{entered();await texture(b);},control.signal);frames.track(waiting,control.signal,a);await started;await Promise.resolve();control.abort();await expect(waiting).rejects.toMatchObject({name:'AbortError'});release();await frames.dispose();expect(root.isConnected).toBe(true);
});
it('aborts while an original image is still decoding instead of hanging Scene cleanup',async()=>{
 const {rasterizeDomTexture}=await import('../src/composition/dom-texture.js');const root=document.createElement('div'),image=document.createElement('img');root.append(image);document.body.append(root);
 const previous=Object.getOwnPropertyDescriptor(document,'fonts');Object.defineProperty(document,'fonts',{configurable:true,value:{ready:Promise.resolve()}});Object.defineProperty(image,'decode',{value:()=>new Promise(()=>{})});
 try{const controller=new AbortController(),work=rasterizeDomTexture(root,{width:10,height:10},{version:1,time:0,pixelRatio:1,signal:controller.signal});controller.abort();await expect(work).rejects.toMatchObject({name:'AbortError'});}finally{if(previous)Object.defineProperty(document,'fonts',previous);else delete (document as any).fonts;}
});
it('snapshots explicit canvas input only after its producer completes, without encoding or clearing the source',async()=>{
 const {a,b,frames}=fixture(),signal=new AbortController().signal;
 b.width=20;b.height=12;
 vi.spyOn(HTMLCanvasElement.prototype,'toDataURL').mockImplementation(()=>{throw new Error('must not encode');});
 let release!:()=>void;frames.track(new Promise<void>(done=>{release=done;}),signal,b);
 let snapshot:HTMLCanvasElement|undefined;
 const session=frames.canvas(a,'2d',20,12);
 const work=session.draw(0,async({texture}:CanvasFrameContext<CanvasRenderingContext2D>)=>{
  const result=await texture(b,{source:'bitmap'});snapshot=result.source;
  expect(snapshot).not.toBe(b);expect(result.pixelWidth).toBe(20);expect(result.pixelHeight).toBe(12);
 },signal);
 await Promise.resolve();expect(snapshot).toBeUndefined();release();await work;
 expect(b.width).toBe(20);expect(b.height).toBe(12);expect(snapshot!.width).toBe(0);
 await expect(session.draw(0,async({texture}:CanvasFrameContext<CanvasRenderingContext2D>)=>{await texture(b,{source:'bitmap',width:10} as any);},signal)).rejects.toThrow(/does not accept/);
 await expect(session.draw(0,async({texture}:CanvasFrameContext<CanvasRenderingContext2D>)=>{await texture(b.parentElement!,{source:'bitmap'});},signal)).rejects.toThrow(/feedback/);
 await frames.dispose();
});
it('captures intrinsic image pixels independently of CSS size after image readiness',async()=>{
 const {root,a,frames}=fixture(),image=document.createElement('img');root.append(image);image.style.width='2px';image.style.transform='scale(4)';
 Object.defineProperties(image,{naturalWidth:{value:32},naturalHeight:{value:18},complete:{value:false}});
 const decode=vi.fn(async()=>{});Object.defineProperty(image,'decode',{value:decode});
 vi.spyOn(HTMLCanvasElement.prototype,'toDataURL').mockImplementation(()=>{throw Error('no encoding');});
 const session=frames.canvas(a,'2d',8,8,2),signal=new AbortController().signal;
 await session.draw(0,async({texture}:CanvasFrameContext<CanvasRenderingContext2D>)=>{
  const bitmap=await texture(image,{source:'bitmap'});expect(bitmap.width).toBe(32);expect(bitmap.height).toBe(18);expect(bitmap.pixelRatio).toBe(1);
 },signal);
 expect(decode).toHaveBeenCalledOnce();expect(image.style.width).toBe('2px');await frames.dispose();
});
it('waits for tracked video preparation and rejects a playing video bitmap',async()=>{
 const {root,a,frames}=fixture(),video=document.createElement('video'),signal=new AbortController().signal;root.append(video);
 Object.defineProperties(video,{videoWidth:{value:40},videoHeight:{value:24},readyState:{value:2},paused:{value:true,configurable:true},seeking:{value:false}});
 let release!:()=>void;frames.track(new Promise<void>(done=>{release=done;}),signal,video);
 let copied=false;const session=frames.canvas(a,'2d',8,8),work=session.draw(0,async({texture}:CanvasFrameContext<CanvasRenderingContext2D>)=>{const bitmap=await texture(video,{source:'bitmap'});expect(bitmap.pixelWidth).toBe(40);copied=true;},signal);
 await Promise.resolve();expect(copied).toBe(false);release();await work;expect(copied).toBe(true);
 Object.defineProperty(video,'paused',{value:false});await expect(session.draw(0,async({texture}:CanvasFrameContext<CanvasRenderingContext2D>)=>{await texture(video,{source:'bitmap'});},signal)).rejects.toThrow(/prepared by MotionHarness time/);await frames.dispose();
});
