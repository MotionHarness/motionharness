import { randomUuid } from '../browser-crypto.js';
import { beginMetric, endMetric, measureMetric } from '../performance.js';
declare const __MH_PERF__: boolean;
import { fullscreenVertex, bindShaderUniforms } from './glsl.js';
import { planGpuGraph, textureKey } from './gpu-graph.js';
import type {GpuGraph,GpuShaderPass,TextureFrame} from '@motionharness/sdk';
type RenderOptions={width:number;height:number;pixelRatio:number;time:number;token?:object;signal:AbortSignal;isCurrent?:()=>boolean};
type Target={texture:WebGLTexture;framebuffer:WebGLFramebuffer;width:number;height:number;refs:number};
export interface GpuInput {target:Target;source:HTMLCanvasElement;pixelWidth:number;pixelHeight:number;token?:object;release():void}
export interface GpuStats {deviceId:string;contextsCreated:number;contextLosses:number;recoveries:number;programsCompiled:number;targetsCreated:number;storageChanges:number;passes:number;uploads:number;directInputs:number;presentations:number;liveOutputs:number;pooledTargets:number;disposed:boolean}
/** One opaque device per Scene. All access is serialized; only final presentation
 * touches a visible canvas. Intermediate outputs remain framebuffer textures. */
export function createSceneGpu(){
 const deviceId=randomUuid();let canvas=document.createElement('canvas');let gl:WebGL2RenderingContext|undefined,closed=false,queue=Promise.resolve();
 const stats={contextsCreated:0,contextLosses:0,recoveries:0,programsCompiled:0,targetsCreated:0,storageChanges:0,passes:0,uploads:0,directInputs:0,presentations:0};
 const targets=new Set<Target>(),pool:Target[]=[],outputs=new Map<HTMLCanvasElement,{target:Target;token?:object}>(),programs=new Map<string,WebGLProgram>();
 const active=()=>{if(closed)throw new Error('Scene GPU device is disposed');};
 function device(){active();if(!gl){gl=canvas.getContext('webgl2',{alpha:true,premultipliedAlpha:true,preserveDrawingBuffer:true})??undefined;if(!gl)throw new Error('WebGL2 is unavailable');stats.contextsCreated++;}if(gl.isContextLost())throw new Error('Scene GPU context was lost');return gl;}
 // Lost handles must never enter a fresh context. Visible completed outputs remain
 // available as same-frame CPU snapshots for downstream passes.
 function recover(){active();stats.contextLosses++;targets.clear();pool.length=0;programs.clear();canvas.width=canvas.height=0;canvas=document.createElement('canvas');gl=undefined;device();stats.recoveries++;}
 function shader(type:number,source:string){const g=device(),s=g.createShader(type);if(!s)throw new Error('Cannot allocate GPU shader');g.shaderSource(s,source);g.compileShader(s);if(!g.getShaderParameter(s,g.COMPILE_STATUS)){const message=g.getShaderInfoLog(s);g.deleteShader(s);throw new Error(`GPU shader compilation failed: ${message}`);}return s;}
 function fullProgram(definition:GpuShaderPass){
  const key='full:'+JSON.stringify([definition.vertexShader??fullscreenVertex,definition.fragmentShader]),cached=programs.get(key);if(cached){programs.delete(key);programs.set(key,cached);return cached;}
  const g=device(),v=shader(g.VERTEX_SHADER,definition.vertexShader??fullscreenVertex);let f:WebGLShader|undefined,p:WebGLProgram|null=null;
  try{f=shader(g.FRAGMENT_SHADER,definition.fragmentShader);p=g.createProgram();if(!p)throw new Error('Cannot allocate GPU program');
   g.attachShader(p,v);g.attachShader(p,f);g.linkProgram(p);if(!g.getProgramParameter(p,g.LINK_STATUS))throw new Error(`GPU shader link failed: ${g.getProgramInfoLog(p)}`);
   for(let i=0;i<g.getProgramParameter(p,g.ACTIVE_ATTRIBUTES);i++){const attribute=g.getActiveAttrib(p,i);if(attribute&&!attribute.name.startsWith('gl_')&&g.getAttribLocation(p,attribute.name)>=0)throw new Error(`Vertex attribute ${attribute.name}: fullscreen vertexShader requires gl_VertexID; use Canvas webgl2 for vertex buffers`);}
   programs.set(key,p);stats.programsCompiled++;if(programs.size>64){const first=programs.keys().next().value!;g.deleteProgram(programs.get(first)!);programs.delete(first);}return p;
  }catch(error){if(p)g.deleteProgram(p);throw error;}finally{g.deleteShader(v);if(f)g.deleteShader(f);}
 }
 function fullPass(target:Target|null,definition:GpuShaderPass,textures:Readonly<Record<string,Target>>){
  const passMetric=typeof __MH_PERF__!=='undefined'&&__MH_PERF__?beginMetric():undefined;
  const g=device();if(Object.keys(textures).length>g.getParameter(g.MAX_TEXTURE_IMAGE_UNITS))throw new Error('GPU pass exceeds texture unit limit');
  const p=fullProgram(definition);g.bindFramebuffer(g.FRAMEBUFFER,target?.framebuffer??null);g.viewport(0,0,target?.width??canvas.width,target?.height??canvas.height);
  g.disable(g.BLEND);g.disable(g.DEPTH_TEST);g.disable(g.SCISSOR_TEST);g.disable(g.CULL_FACE);g.colorMask(true,true,true,true);g.useProgram(p);
  const uniforms=()=>bindShaderUniforms(g,p,definition.uniforms,Object.fromEntries(Object.entries(textures).map(([name,value])=>[name,value.texture])));
  if(typeof __MH_PERF__!=='undefined'&&__MH_PERF__)measureMetric('gpu.uniforms',uniforms);else uniforms();
  g.drawArrays(g.TRIANGLES,0,3);if(g.isContextLost()||g.getError()!==g.NO_ERROR)throw new Error('GPU pass failed or context was lost');
  if(typeof __MH_PERF__!=='undefined'&&__MH_PERF__)endMetric(passMetric,'gpu.draw-pass');
 }
 function alphaCopy(source:Target,target:Target|null,straight?:boolean){
  fullPass(target,{fragmentShader:`#version 300 es
precision highp float;
in vec2 vUV; uniform sampler2D source; out vec4 color;
void main(){vec4 c=texture(source,vUV);color=${straight===undefined?'c':straight?'c.a>0.0?vec4(c.rgb/c.a,c.a):vec4(0.0)':'vec4(c.rgb*c.a,c.a)'};}`},{source});
 }
 function destroy(target:Target){gl?.deleteFramebuffer(target.framebuffer);gl?.deleteTexture(target.texture);targets.delete(target);}
 function acquire(width:number,height:number){const g=device();let index=pool.findIndex(target=>target.width===width&&target.height===height),target=index<0?undefined:pool.splice(index,1)[0];
  if(target){target.refs=1;return target;}
  if(!target){const texture=g.createTexture(),framebuffer=g.createFramebuffer();if(!texture||!framebuffer){if(texture)g.deleteTexture(texture);if(framebuffer)g.deleteFramebuffer(framebuffer);throw new Error('Cannot allocate GPU target');}target={texture,framebuffer,width:0,height:0,refs:0};targets.add(target);stats.targetsCreated++;}
  target.refs=1;g.bindTexture(g.TEXTURE_2D,target.texture);g.texParameteri(g.TEXTURE_2D,g.TEXTURE_MIN_FILTER,g.LINEAR);g.texParameteri(g.TEXTURE_2D,g.TEXTURE_MAG_FILTER,g.LINEAR);g.texParameteri(g.TEXTURE_2D,g.TEXTURE_WRAP_S,g.CLAMP_TO_EDGE);g.texParameteri(g.TEXTURE_2D,g.TEXTURE_WRAP_T,g.CLAMP_TO_EDGE);
  if(target.width!==width||target.height!==height){const storageMetric=typeof __MH_PERF__!=='undefined'&&__MH_PERF__?beginMetric():undefined;g.texImage2D(g.TEXTURE_2D,0,g.RGBA8,width,height,0,g.RGBA,g.UNSIGNED_BYTE,null);target.width=width;target.height=height;stats.storageChanges++;if(typeof __MH_PERF__!=='undefined'&&__MH_PERF__)endMetric(storageMetric,'gpu.target-storage');}
  g.bindFramebuffer(g.FRAMEBUFFER,target.framebuffer);g.framebufferTexture2D(g.FRAMEBUFFER,g.COLOR_ATTACHMENT0,g.TEXTURE_2D,target.texture,0);if(g.checkFramebufferStatus(g.FRAMEBUFFER)!==g.FRAMEBUFFER_COMPLETE||g.getError()!==g.NO_ERROR){destroy(target);throw new Error('GPU target allocation failed');}return target;
 }
 function release(target:Target){
  if(!targets.has(target)||--target.refs>0)return;
  if(closed){destroy(target);return;}
  pool.push(target);
  let bytes=pool.reduce((sum,value)=>sum+value.width*value.height*4,0);
  // Retain compatible sizes across graphs instead of resizing eight targets on
  // every pyramid pass. Both entry count and allocated pixel bytes are bounded.
  while(pool.length>64||bytes>128*1024*1024){const oldest=pool.shift()!;bytes-=oldest.width*oldest.height*4;destroy(oldest);}
 }

 function renderGraph(element:HTMLCanvasElement,inputs:Readonly<Record<string,TextureFrame|GpuInput>>,graph:GpuGraph,options:RenderOptions){
  active();const definition=structuredClone(graph),plan=planGpuGraph(definition,Object.keys(inputs)),{signal}=options;
  const queueMetric=typeof __MH_PERF__!=='undefined'&&__MH_PERF__?beginMetric():undefined;
  const work=queue.catch(()=>{}).then(()=>{if(typeof __MH_PERF__!=='undefined'&&__MH_PERF__)endMetric(queueMetric,'gpu.queue');for(let attempt=0;;attempt++){
   active();signal.throwIfAborted();
   try{
    const g=device(),width=Math.ceil(options.width*options.pixelRatio),height=Math.ceil(options.height*options.pixelRatio),maximum=g.getParameter(g.MAX_TEXTURE_SIZE) as number;
    const validSize=(w:number,h:number)=>{if(![w,h].every(value=>Number.isSafeInteger(value)&&value>0&&value<=maximum))throw new Error('GPU dimensions exceed device limits');};
    if(![options.width,options.height,options.pixelRatio].every(value=>Number.isFinite(value)&&value>0)||!Number.isFinite(options.time))throw new Error('Invalid GPU dimensions/time');
    validSize(width,height);
    const held=new Set<Target>(),values=new Map<string,Target>(),uses=new Map<string,number>();
    const count=(key:string)=>uses.set(key,(uses.get(key)??0)+1);
    for(const node of plan.passes){for(const ref of Object.values(node.textures??{}))count(textureKey(ref));}
    count(textureKey(definition.output));
    const consume=(key:string)=>{const remaining=(uses.get(key)??1)-1;uses.set(key,remaining);if(!remaining){const target=values.get(key);if(target&&held.delete(target))release(target);values.delete(key);}};
    const executeMetric=typeof __MH_PERF__!=='undefined'&&__MH_PERF__?beginMetric():undefined;
    try{
     const uploadMetric=typeof __MH_PERF__!=='undefined'&&__MH_PERF__?beginMetric():undefined;
     for(const name of plan.inputs){
      const input=inputs[name];validSize(input.pixelWidth,input.pixelHeight);let target:Target;
      if('target' in input){const record=outputs.get(input.source);if(!record||record.target!==input.target||record.token!==input.token||input.token!==options.token)throw new Error('GPU input belongs to a different or expired frame');}
      if('target' in input&&targets.has(input.target))target=input.target;
      else{target=acquire(input.pixelWidth,input.pixelHeight);held.add(target);g.bindTexture(g.TEXTURE_2D,target.texture);g.pixelStorei(g.UNPACK_FLIP_Y_WEBGL,true);g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL,true);g.texImage2D(g.TEXTURE_2D,0,g.RGBA,g.RGBA,g.UNSIGNED_BYTE,input.source);stats.uploads++;}
      values.set(`input:${name}`,target);
     }
     if(typeof __MH_PERF__!=='undefined'&&__MH_PERF__)endMetric(uploadMetric,'gpu.upload');
     for(const node of plan.passes){
      signal.throwIfAborted();const logicalWidth=node.size?.width??options.width,logicalHeight=node.size?.height??options.height;
      const w=Math.ceil(logicalWidth*options.pixelRatio),h=Math.ceil(logicalHeight*options.pixelRatio);validSize(w,h);
      let target=acquire(w,h);held.add(target);
      const textures=Object.fromEntries(Object.entries(node.textures??{}).map(([name,ref])=>[name,values.get(textureKey(ref))!]));
      try{
        const straight=node.alphaMode!=='premultiplied',converted=new Map<Target,Target>();
        try{
         if(straight)for(const [name,source]of Object.entries(textures)){
          let convertedSource=converted.get(source);if(!convertedSource){convertedSource=acquire(source.width,source.height);held.add(convertedSource);converted.set(source,convertedSource);alphaCopy(source,convertedSource,true);}textures[name]=convertedSource;
         }
         fullPass(target,node,textures);
         if(straight){const premultiplied=acquire(w,h);held.add(premultiplied);alphaCopy(target,premultiplied,false);held.delete(target);release(target);target=premultiplied;}
        }finally{for(const value of converted.values())if(held.delete(value))release(value);}
      }catch(error){throw new Error(`GPU pass ${node.id}: ${error instanceof Error?error.message:String(error)}`,{cause:error});}
      stats.passes++;values.set(`pass:${node.id}`,target);for(const ref of Object.values(node.textures??{}))consume(textureKey(ref));
     }
     const presentationMetric=typeof __MH_PERF__!=='undefined'&&__MH_PERF__?beginMetric():undefined;
     let current=values.get(textureKey(definition.output))!;
     if(!held.has(current)||current.width!==width||current.height!==height){const target=acquire(width,height);held.add(target);alphaCopy(current,target);current=target;}
     if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
     alphaCopy(current,null);if(typeof __MH_PERF__!=='undefined'&&__MH_PERF__)measureMetric('gpu.finish',()=>g.finish());else g.finish();if(g.isContextLost())throw new Error('Scene GPU context was lost before presentation');
     signal.throwIfAborted();if(options.isCurrent&&!options.isCurrent())throw new Error('GPU frame changed before presentation');
     const output=element.getContext('2d');if(!output)throw new Error('GPU presentation surface unavailable');
     const present=()=>{output.clearRect(0,0,width,height);output.drawImage(canvas,0,0);};
     if(typeof __MH_PERF__!=='undefined'&&__MH_PERF__)measureMetric('gpu.present-copy',present);else present();
     if(typeof __MH_PERF__!=='undefined'&&__MH_PERF__)endMetric(presentationMetric,'gpu.presentation');
     const old=outputs.get(element);outputs.set(element,{target:current,token:options.token});held.delete(current);if(old)release(old.target);
     stats.presentations++;element.dataset.mhPreparedTime=String(options.time);element.dataset.mhGpuDevice=deviceId;
    }finally{if(typeof __MH_PERF__!=='undefined'&&__MH_PERF__)endMetric(executeMetric,'gpu.execute');for(const target of held)release(target);}
    return;
   }catch(error){signal.throwIfAborted();if(!gl?.isContextLost())throw error;if(attempt>=2)throw new Error('Scene GPU recovery failed after two retries',{cause:error});recover();}
  }});queue=work;return work;
 }
 return {
  read():GpuStats{return {...stats,deviceId,liveOutputs:outputs.size,pooledTargets:pool.length,disposed:closed};},
  input(element:Element,token?:object):GpuInput|undefined{active();const record=outputs.get(element as HTMLCanvasElement);if(!record||record.token!==token)return;record.target.refs++;let released=false;stats.directInputs++;return {target:record.target,source:element as HTMLCanvasElement,pixelWidth:record.target.width,pixelHeight:record.target.height,token,release(){if(!released){released=true;release(record.target);}}};},
  releaseOutput(element:HTMLCanvasElement){const old=outputs.get(element);if(old){outputs.delete(element);release(old.target);}},
  renderGraph,
  async dispose(){if(closed)return;closed=true;await queue.catch(()=>{});outputs.clear();pool.length=0;for(const target of [...targets])destroy(target);for(const p of programs.values())gl?.deleteProgram(p);programs.clear();gl?.getExtension('WEBGL_lose_context')?.loseContext();canvas.width=canvas.height=0;},
 };
}
