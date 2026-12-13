import { expect, it, vi } from 'vitest';
import type { GpuGraph } from '@motionharness/sdk';
import { bindShaderUniforms } from '../src/composition/glsl.js';
import { planGpuGraph } from '../src/composition/gpu-graph.js';

function glFixture(entries: {name:string;type:string;size?:number}[]) {
  const setters = Object.fromEntries(['uniform1fv','uniform2fv','uniform1iv','uniform1uiv','uniformMatrix3fv','uniform1i'].map(name=>[name,vi.fn()]));
  const gl:any=new Proxy({...setters,getProgramParameter:()=>entries.length,getActiveUniform:(_:unknown,i:number)=>({...entries[i],size:entries[i].size??1}),getUniformLocation:(_:unknown,name:string)=>name,activeTexture(){},bindTexture(){}},
    {get:(target,key:string)=>key in target?(target as Record<string, any>)[key]:key});
  return {gl,setters};
}

const fragmentShader = '#version 300 es\nprecision highp float;in vec2 vUV;uniform sampler2D source;out vec4 color;void main(){color=texture(source,vUV);}';
const graph: GpuGraph = { passes: [
  { id: 'combine', textures: { source: {pass:'blur'}, mask: { input: 'mask' }, original: { input: 'scene' } }, fragmentShader },
  { id: 'unused', textures:{source:{input:'unused'}}, fragmentShader },
  { id: 'blur', textures:{source:{input:'scene'}}, size: { width: 64, height: 32 }, fragmentShader },
], output: { pass: 'combine' } };

it('rejects obsolete shorthand instead of retaining a second shader contract', () => {
  for (const pass of [
    {id:'old',fragment:'vec4 effect(vec2 uv){return vec4(1.0);}'},
    {id:'old',fragmentShader:'#version 300 es\nvoid main(){}',mix:.5},
    {id:'old',fragmentShader:'#version 300 es\nvoid main(){}',enabled:false},
  ]) expect(()=>planGpuGraph({passes:[pass as any],output:{pass:'old'}},[])).toThrow();
});
it('binds declared GLSL integer, matrix and array types without guessing from JS scalar shape',()=>{
  const {gl,setters}=glFixture([{name:'count',type:'INT'},{name:'mask',type:'UNSIGNED_INT'},{name:'weights[0]',type:'FLOAT',size:2},{name:'transform',type:'FLOAT_MAT3'}]);
  bindShaderUniforms(gl,{} as WebGLProgram,{count:3,mask:4294967295,weights:[.25,.75],transform:[1,0,0,0,1,0,0,0,1]},{});
  expect(setters.uniform1iv).toHaveBeenCalledWith('count',[3]);
  expect(setters.uniform1uiv).toHaveBeenCalledWith('mask',[4294967295]);
  expect(setters.uniform1fv).toHaveBeenCalledWith('weights[0]',[.25,.75]);
  expect(setters.uniformMatrix3fv).toHaveBeenCalledWith('transform',false,[1,0,0,0,1,0,0,0,1]);
});
it('requires every active uniform and texture to be explicitly bound and rejects type/size mismatch',()=>{
  const {gl}=glFixture([{name:'amount',type:'FLOAT_VEC2'}]);
  expect(()=>bindShaderUniforms(gl,{} as WebGLProgram,{},{})).toThrow(/amount.*supply/);
  expect(()=>bindShaderUniforms(gl,{} as WebGLProgram,{amount:1},{})).toThrow(/amount.*2 finite/);
  const sampler=glFixture([{name:'background',type:'SAMPLER_2D'}]);
  expect(()=>bindShaderUniforms(sampler.gl,{} as WebGLProgram,{},{})).toThrow(/textures.background/);
});
it('accepts procedural full shaders and rejects ambiguous shorthand conventions',()=>{
  const pass={id:'fill',fragmentShader:'#version 300 es\nprecision highp float;out vec4 color;void main(){color=vec4(1.0);}'};
  expect(planGpuGraph({passes:[pass],output:{pass:'fill'}},[]).inputs).toEqual([]);
  expect(()=>planGpuGraph({passes:[{...pass,input:{input:'source'}} as any],output:{pass:'fill'}},['source'])).toThrow(/remove shorthand/);
});
it('schedules branched dependencies before consumers and prunes unused inputs/passes', () => {
  const plan = planGpuGraph(graph, ['scene', 'mask', 'unused']);
  expect(plan.passes.map(pass => pass.id)).toEqual(['blur', 'combine']);
  expect(plan.inputs).toEqual(['scene', 'mask']);
  expect(planGpuGraph({passes:[],output:{input:'scene'}}, ['scene']).passes).toEqual([]);
});
it('rejects missing inputs, pass cycles, ambiguous references and duplicate identities', () => {
  expect(() => planGpuGraph(graph, ['scene'])).toThrow(/Unknown GPU input/);
  for (const change of [
    (g: any) => { g.passes[2].textures.source = { pass: 'combine' }; },
    (g: any) => { g.passes[1].id = 'blur'; },
    (g: any) => { g.output = { pass: 'missing' }; },
    (g: any) => { g.output = { pass: 'blur', input: 'scene' }; },
    (g: any) => { g.passes[2].size.width = Infinity; },
    (g: any) => { g.passes[0].textures = { 'bad-name': { input: 'scene' } }; },
    (g: any) => { g.passes[0].uniforms = { mask: 1 }; },
  ]) {
    const changed = structuredClone(graph); change(changed);
    expect(() => planGpuGraph(changed, ['scene', 'mask', 'unused'])).toThrow();
  }
});
it('validates unreachable branches instead of hiding invalid graphs', () => {
  const changed = structuredClone(graph) as any;
  changed.passes[1].textures.source = { pass: 'unused' };
  expect(() => planGpuGraph(changed, ['scene', 'mask', 'unused'])).toThrow(/cycle/);
});
