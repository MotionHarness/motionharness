import { expect, it } from 'vitest';
import { planGpuGraph } from '../src/composition/gpu-graph.js';
import type { GpuGraph } from '@motionharness/sdk';
const fragmentShader = '#version 300 es\nprecision highp float;in vec2 vUV;uniform sampler2D source;out vec4 color;void main(){color=texture(source,vUV);}';
const graph: GpuGraph = { passes: [
  { id: 'combine', textures: { source: {pass:'blur'}, mask: { input: 'mask' }, original: { input: 'scene' } }, fragmentShader },
  { id: 'unused', textures:{source:{input:'unused'}}, fragmentShader },
  { id: 'blur', textures:{source:{input:'scene'}}, size: { width: 64, height: 32 }, fragmentShader },
], output: { pass: 'combine' } };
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
