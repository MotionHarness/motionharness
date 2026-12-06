import { expect, it, vi } from 'vitest';
import { bindShaderUniforms } from '../src/composition/glsl.js';
import { planGpuGraph } from '../src/composition/gpu-graph.js';
function fixture(entries: {name:string;type:string;size?:number}[]) {
  const setters = Object.fromEntries(['uniform1fv','uniform2fv','uniform1iv','uniform1uiv','uniformMatrix3fv','uniform1i'].map(name=>[name,vi.fn()]));
  const gl:any=new Proxy({...setters,getProgramParameter:()=>entries.length,getActiveUniform:(_:unknown,i:number)=>({...entries[i],size:entries[i].size??1}),getUniformLocation:(_:unknown,name:string)=>name,activeTexture(){},bindTexture(){}},
    {get:(target,key:string)=>key in target?(target as Record<string, any>)[key]:key});
  return {gl,setters};
}
it('binds declared GLSL integer, matrix and array types without guessing from JS scalar shape',()=>{
  const {gl,setters}=fixture([{name:'count',type:'INT'},{name:'mask',type:'UNSIGNED_INT'},{name:'weights[0]',type:'FLOAT',size:2},{name:'transform',type:'FLOAT_MAT3'}]);
  bindShaderUniforms(gl,{} as WebGLProgram,{count:3,mask:4294967295,weights:[.25,.75],transform:[1,0,0,0,1,0,0,0,1]},{});
  expect(setters.uniform1iv).toHaveBeenCalledWith('count',[3]);
  expect(setters.uniform1uiv).toHaveBeenCalledWith('mask',[4294967295]);
  expect(setters.uniform1fv).toHaveBeenCalledWith('weights[0]',[.25,.75]);
  expect(setters.uniformMatrix3fv).toHaveBeenCalledWith('transform',false,[1,0,0,0,1,0,0,0,1]);
});
it('requires every active uniform and texture to be explicitly bound and rejects type/size mismatch',()=>{
  const {gl}=fixture([{name:'amount',type:'FLOAT_VEC2'}]);
  expect(()=>bindShaderUniforms(gl,{} as WebGLProgram,{},{})).toThrow(/amount.*supply/);
  expect(()=>bindShaderUniforms(gl,{} as WebGLProgram,{amount:1},{})).toThrow(/amount.*2 finite/);
  const sampler=fixture([{name:'background',type:'SAMPLER_2D'}]);
  expect(()=>bindShaderUniforms(sampler.gl,{} as WebGLProgram,{},{})).toThrow(/textures.background/);
});
it('accepts procedural full shaders and rejects ambiguous shorthand conventions',()=>{
  const pass={id:'fill',fragmentShader:'#version 300 es\nprecision highp float;out vec4 color;void main(){color=vec4(1.0);}'};
  expect(planGpuGraph({passes:[pass],output:{pass:'fill'}},[]).inputs).toEqual([]);
  expect(()=>planGpuGraph({passes:[{...pass,input:{input:'source'}} as any],output:{pass:'fill'}},['source'])).toThrow(/remove shorthand/);
});
