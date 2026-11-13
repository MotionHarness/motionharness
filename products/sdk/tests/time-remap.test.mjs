import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluateTimeRemap } from '../dist/time-remap.js';
const curve = points => ({ keyframes: points.map(([time,value,easing='linear'],id)=>({id:String(id),time,value,easing})) });
test('time remapping is seekable, holds endpoints and does not integrate playback history',()=>{
  const map=curve([[0,0],[1,.5],[2,2],[3,2],[4,0]]);
  for(const [input,expected] of [[2.5,2],[.5,.25],[3.5,1],[1.5,1.25],[-1,0],[5,0],[.5,.25]]) assert.equal(evaluateTimeRemap(input,map),expected);
  assert.equal(evaluateTimeRemap(-3),-3);
});
test('cubic curves retain intentional overshoot',()=>{
  const map=curve([[0,0,{type:'cubic-bezier',x1:.3,y1:2,x2:.7,y2:2}],[1,1]]);
  assert(evaluateTimeRemap(.5,map)>1);
  assert.throws(()=>evaluateTimeRemap(NaN,map));
});

test('step boundaries and sub-epsilon durations follow the shared keyframe evaluator',()=>{
  assert.equal(evaluateTimeRemap(0,curve([[0,0,'step-start'],[1,2]])),2);
  assert.equal(evaluateTimeRemap(0,curve([[0,0,'step-end'],[1,2]])),0);
  assert.equal(evaluateTimeRemap(1,curve([[0,0,'step-end'],[1,2]])),2);
  assert.equal(evaluateTimeRemap(5e-18,curve([[0,0],[1e-17,1]])),5e-18/Number.EPSILON);
});

test('matches the shared Rust/SDK golden time curves, including exact slices',async()=>{
  const {readFile}=await import('node:fs/promises');
  const fixture=JSON.parse(await readFile(new URL('../../../packages/edit-kernel/tests/fixtures/time-remap-golden.json',import.meta.url),'utf8'));
  for(const {name,remap,samples} of fixture.cases)for(const {time,value} of [...samples].reverse())
    assert(Math.abs(evaluateTimeRemap(time,remap)-value)<fixture.tolerance,`${name} at ${time}`);
});
