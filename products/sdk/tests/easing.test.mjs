import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cubicBezier, evaluateEasing, isParameterEasing } from '../dist/easing.js';
import { defineComponent, defineComposition, discoverComposition, field } from '../dist/index.js';
test('Bezier solves x before y, preserves endpoints and permits controlled overshoot',()=>{
 const curve=cubicBezier(1/3,0,2/3,0);
 assert(Math.abs(evaluateEasing(curve,.5)-.125)<1e-6);
 assert.equal(evaluateEasing(curve,-1),0);assert(Math.abs(evaluateEasing(curve,2)-4)<1e-12);
 assert(evaluateEasing(cubicBezier(.2,2,.8,2),.6)>1);
 assert.equal(evaluateEasing(cubicBezier(0,0,1,1),.25).toFixed(6),'0.250000');
 for(const point of [[-1,0,1,1],[0,0,2,1],[0,NaN,1,1]])assert.throws(()=>cubicBezier(...point));
 assert.equal(isParameterEasing({type:'cubic-bezier',x1:0,y1:0,x2:1,y2:Infinity}),false);
});
test('default animation discovery preserves exact curve data without aliasing authored objects',()=>{
 const easing={type:'cubic-bezier',x1:.3,y1:-.2,x2:.7,y2:1.2};
 const component=defineComponent({id:'test',parameters:{x:field.number({label:'X',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:1,easing}]}})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'test',component,width:100,height:100,fps:30,duration:2}));
 easing.x1=.9;assert.equal(schema.components.test.parameters.x.defaultAnimation.keyframes[1].easing.x1,.3);
});

test('CSS names match CSS curves while explicitly mathematical curves retain their definitions', async()=>{
 const {readFile}=await import('node:fs/promises');const {NAMED_EASINGS}=await import('../dist/easing.js');
 const reference=JSON.parse(await readFile(new URL('./fixtures/named-easings.json',import.meta.url),'utf8'));
 assert(Math.abs(evaluateEasing('ease-in',.5)-.3153568126)<1e-6);assert(Math.abs(evaluateEasing('ease-out',.5)-.6846431874)<1e-6);assert.equal(evaluateEasing('step-start',0),1);
 for(const name of NAMED_EASINGS.filter(name=>!['linear','ease','ease-in','ease-out','ease-in-out','step-start','step-end','quad-in','quad-out'].includes(name)))for(const [index,time] of reference.times.entries())assert(Math.abs(evaluateEasing(name,time)-reference.values[name][index])<1e-12,`${name} at ${time}`);
 assert.throws(()=>evaluateEasing('unknown',.5),/Invalid easing/);
});
