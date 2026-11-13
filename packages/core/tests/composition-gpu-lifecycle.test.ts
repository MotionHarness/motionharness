// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createSceneGpu } from '../src/composition/gpu.js';
import type { GpuGraph, TextureFrame } from '@motionharness/sdk';
afterEach(() => vi.restoreAllMocks());
function fixture() {
  let failShader = false, loseOnce = false, loseAlways = false;
  const contexts: any[] = [];
  const present = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((kind: string) => {
    if (kind === '2d') return { clearRect() {}, drawImage: present };
    let lost = false;
    const gl: any = new Proxy({
      getParameter: (parameter: string) => parameter === 'MAX_TEXTURE_SIZE' ? 4096 : 16,
      createTexture: () => ({}), createFramebuffer: () => ({}), createShader: () => ({}), createProgram: () => ({}),
      getShaderParameter: () => !failShader, getShaderInfoLog: () => 'injected shader failure', getProgramParameter: (_:unknown,key:string) => key==='LINK_STATUS'?true:0,
      getUniformLocation: () => ({}), checkFramebufferStatus: () => 'FRAMEBUFFER_COMPLETE', getError: () => 'NO_ERROR',
      isContextLost: () => lost,
      finish: () => { if (loseOnce || loseAlways) { lost = true; loseOnce = false; } },
      getExtension: () => ({ loseContext: () => { lost = true; } }),
    }, { get(target, key: string) { if (key in target) return (target as Record<string, any>)[key]; return /^[A-Z0-9_]+$/.test(key) ? key : () => {}; } });
    contexts.push(gl); return gl;
  }) as any);
  const source = document.createElement('canvas'); source.width = source.height = 8;
  const input: TextureFrame = {version:1,source,width:8,height:8,pixelWidth:8,pixelHeight:8,pixelRatio:1,time:0,colorSpace:'srgb',origin:{x:0,y:0}};
  const output = document.createElement('canvas'), gpu = createSceneGpu(), token = {};
  const options = {width:8,height:8,pixelRatio:1,time:0,token,signal:new AbortController().signal};
  const graph: GpuGraph = {passes:[
    {id:'small',alphaMode:'premultiplied',textures:{source:{input:'source'}},size:{width:4,height:4},fragmentShader:'#version 300 es\nprecision highp float;in vec2 vUV;uniform sampler2D source;out vec4 color;void main(){color=texture(source,vUV);}'},
    {id:'join',alphaMode:'premultiplied',textures:{source:{pass:'small'},original:{input:'source'}},fragmentShader:'#version 300 es\nprecision highp float;in vec2 vUV;uniform sampler2D source;out vec4 color;void main(){color=texture(source,vUV);}'},
  ],output:{pass:'join'}};
  return {gpu,input,output,options,graph,present,contexts,setFailure(value:boolean){failShader=value;},lose(){loseOnce=true;},losePersistently(){loseAlways=true;}};
}
it('bounds intermediate allocations and releases outputs on disposal', async () => {
  const f=fixture();
  for(let time=0;time<20;time++)await f.gpu.renderGraph(f.output,{source:f.input},f.graph,{...f.options,time});
  expect(f.gpu.read().targetsCreated).toBeLessThanOrEqual(5);
  expect(f.gpu.read().liveOutputs).toBe(1);
  f.gpu.releaseOutput(f.output);expect(f.gpu.read().liveOutputs).toBe(0);
  await f.gpu.dispose();expect(f.gpu.read()).toMatchObject({pooledTargets:0,disposed:true});
});
it('leaves the prior output intact after shader errors, cancellation and stale-frame rejection', async () => {
  const f=fixture();await f.gpu.renderGraph(f.output,{source:f.input},f.graph,f.options);
  f.setFailure(true);const changed=structuredClone(f.graph);(changed.passes[1] as any).fragmentShader+=' '; // force a new program
  await expect(f.gpu.renderGraph(f.output,{source:f.input},changed,{...f.options,time:1})).rejects.toThrow(/shader compilation/);
  f.setFailure(false);const abort=new AbortController();abort.abort();
  await expect(f.gpu.renderGraph(f.output,{source:f.input},f.graph,{...f.options,signal:abort.signal})).rejects.toMatchObject({name:'AbortError'});
  await expect(f.gpu.renderGraph(f.output,{source:f.input},f.graph,{...f.options,isCurrent:()=>false})).rejects.toThrow(/changed/);
  expect(f.present).toHaveBeenCalledTimes(1);expect(f.output.dataset.mhPreparedTime).toBe('0');
  await f.gpu.renderGraph(f.output,{source:f.input},changed,{...f.options,time:2});
  expect(f.present).toHaveBeenCalledTimes(2);await f.gpu.dispose();
});
it('rebuilds graph resources after context loss and bounds persistent failures', async () => {
  const f=fixture();f.lose();await f.gpu.renderGraph(f.output,{source:f.input},f.graph,f.options);
  expect(f.gpu.read()).toMatchObject({recoveries:1,presentations:1,contextsCreated:2});
  f.losePersistently();await expect(f.gpu.renderGraph(f.output,{source:f.input},f.graph,{...f.options,time:1})).rejects.toThrow(/two retries/);
  expect(f.present).toHaveBeenCalledTimes(1);await f.gpu.dispose();
});
it('rejects a managed input from an expired frame', async () => {
  const f=fixture();await f.gpu.renderGraph(f.output,{source:f.input},f.graph,f.options);
  const direct=f.gpu.input(f.output,f.options.token)!;
  await expect(f.gpu.renderGraph(document.createElement('canvas'),{source:direct},f.graph,{...f.options,token:{}})).rejects.toThrow(/expired frame/);
  direct.release();await f.gpu.dispose();
});
it('retains differently sized targets across a multi-resolution graph without reallocating every frame',async()=>{
 const f=fixture();
 const fragment=f.graph.passes[0].fragmentShader;
 const graph={passes:Array.from({length:12},(_,index)=>({id:`p${index}`,fragmentShader:fragment,alphaMode:'premultiplied' as const,size:{width:8+index,height:8+index},textures:{source:index?{pass:`p${index-1}`}:{input:'source'}}})),output:{pass:'p11'}};
 await f.gpu.renderGraph(f.output,{source:f.input},graph,f.options);
 await f.gpu.renderGraph(f.output,{source:f.input},graph,f.options);
 const warm=f.gpu.read().storageChanges;
 for(let time=2;time<8;time++)await f.gpu.renderGraph(f.output,{source:f.input},graph,{...f.options,time});
 expect(f.gpu.read().storageChanges).toBe(warm);await f.gpu.dispose();
});
