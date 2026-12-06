import { expect, it } from 'vitest';
import { planGpuGraph } from '../src/composition/gpu-graph.js';
it('rejects obsolete shorthand instead of retaining a second shader contract', () => {
  for (const pass of [
    {id:'old',fragment:'vec4 effect(vec2 uv){return vec4(1.0);}'},
    {id:'old',fragmentShader:'#version 300 es\nvoid main(){}',mix:.5},
    {id:'old',fragmentShader:'#version 300 es\nvoid main(){}',enabled:false},
  ]) expect(()=>planGpuGraph({passes:[pass as any],output:{pass:'old'}},[])).toThrow();
});
