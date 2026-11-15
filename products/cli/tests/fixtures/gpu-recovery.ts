import './composition-gpu.js';
import {createSceneGpu} from '../../../../packages/core/src/composition/gpu.js';
import {createCompositionFrameScope} from '@motionharness/core/composition-frames';
import type {TextureFrame} from '@motionharness/sdk';
const check=(condition:unknown,message:string)=>{if(!condition)throw new Error(message);};
const pixel=(canvas:HTMLCanvasElement)=>[...canvas.getContext('2d')!.getImageData(1,1,1,1).data];
// WebGL's normalized 8-bit presentation can round .5 to 127 or 128.
const nearPixel=(canvas:HTMLCanvasElement,expected:readonly number[])=>pixel(canvas).every((value,index)=>Math.abs(value-expected[index])<=1);
const canvas=()=>{const c=document.createElement('canvas');c.width=c.height=4;return c;};
Object.assign(globalThis,{recoveryChecks:async()=>{
 const globals=globalThis as any;
 const manager=createSceneGpu(),source=canvas(),producer=canvas(),consumer=canvas(),token={};
 source.getContext('2d')!.fillStyle='#ff0000';source.getContext('2d')!.fillRect(0,0,4,4);
 const input={source,pixelWidth:4,pixelHeight:4} as TextureFrame;
 const options={width:4,height:4,pixelRatio:1,time:1,token,signal:new AbortController().signal};
 const copy={passes:[],output:{input:'source'}} as const;
 await manager.renderGraph(producer,{source:input},copy,options);
 const lease=manager.input(producer,token)!;
 const device=globals.gpuContexts.at(-1) as WebGL2RenderingContext;
 device.getExtension('WEBGL_lose_context')!.loseContext();
 await manager.renderGraph(consumer,{source:lease},copy,options);lease.release();
 check(pixel(consumer).join() === '255,0,0,255','same-frame producer did not survive context replacement');
 check(manager.read().recoveries===1,'expected exact dependent recovery');
 const stale=manager.input(producer,token)!;
 let rejected=false;try{await manager.renderGraph(consumer,{source:stale},copy,{...options,token:{}});}catch{rejected=true;}finally{stale.release();}
 check(rejected,'stale frame was accepted');await manager.dispose();
 const scope=createCompositionFrameScope(),output=canvas(),session=scope.canvas(output,'webgl2',4,4,1);
 const contexts=new Set<WebGL2RenderingContext>(),times:number[]=[];let lose=true;
 const draw=async(frame:any)=>{const gl=frame.context as WebGL2RenderingContext;contexts.add(gl);times.push(frame.time);gl.clearColor(0,frame.time,0,1);gl.clear(gl.COLOR_BUFFER_BIT);if(lose){lose=false;gl.getExtension('WEBGL_lose_context')!.loseContext();}};
 await session.draw(.5,draw,options.signal);check(contexts.size===2&&times.join()==='0.5,0.5','raw callback was not rerun at same time');check(nearPixel(output,[0,128,0,255]),`raw recovered pixel incorrect: ${pixel(output).join()}`);
 const before=pixel(output).join();let attempts=0;rejected=false;
 try{await session.draw(.75,(frame:any)=>{attempts++;frame.context.getExtension('WEBGL_lose_context').loseContext();},options.signal);}catch(error){rejected=String(error).includes('two retries');}
 check(rejected&&attempts===3,'raw persistent loss was not bounded');check(pixel(output).join()===before,'raw failed frame replaced completed pixels');
 await session.draw(.25,draw,options.signal);check(nearPixel(output,[0,64,0,255]),'raw session did not recover after failure');
 const abort=new AbortController();abort.abort();const count=times.length;try{await session.draw(1,draw,abort.signal);}catch{}check(times.length===count,'aborted callback executed');
 await scope.dispose();return {dependentRecovery:true,staleFrameRejected:true,rawSameTimeRetry:true,rawBoundedFailure:true,rawAbort:true};
}});
