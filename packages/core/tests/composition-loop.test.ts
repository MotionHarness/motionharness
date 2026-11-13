import { expect, it } from 'vitest';
import { defineComponent, defineComposition, discoverComposition, field, mapAnimationTime } from '@motionharness/sdk';
import { createCompositionDocument, editCompositionLoop, editCompositionParameter, evaluateInstanceValues, setCompositionKeyframe, removeCompositionKeyframe } from '../src/composition/document.js';

const schema=discoverComposition(defineComposition({id:'loop',width:100,height:100,fps:30,duration:5,component:defineComponent({id:'point',parameters:{x:field.number({label:'X',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:100}],loop:{start:0,end:1,mode:'repeat'}}})},component:()=>null})}));
it('repeat and ping-pong preserve the first endpoint and deterministic decimal boundaries',()=>{
 const repeat={start:0,end:1,mode:'repeat' as const},ping={...repeat,mode:'ping-pong' as const};
 expect(mapAnimationTime(-.5,repeat)).toBe(-.5);expect(mapAnimationTime(1,repeat)).toBe(1);expect(mapAnimationTime(1.25,repeat)).toBe(.25);expect(mapAnimationTime(1.25,ping)).toBe(.75);expect(mapAnimationTime(2,ping)).toBe(0);expect(mapAnimationTime(2.25,ping)).toBe(.25);
 expect(mapAnimationTime(.3,{start:.1,end:.2,mode:'repeat'})).toBe(.1);
 expect(()=>mapAnimationTime(1,{start:1,end:1,mode:'repeat'})).toThrow();
});
it('loop edits and playhead writes affect the evaluated base time without inventing unreachable keys',()=>{
 let document=createCompositionDocument(schema);const id=document.rootInstanceId,at=(time:number)=>evaluateInstanceValues(document.instances[id],schema,time).x;
 expect(at(1.25)).toBe(25);document=editCompositionLoop(document,schema,{instanceId:id,parameter:'x',loop:{start:0,end:1,mode:'ping-pong'},expectedRevision:document.revision});expect(at(1.25)).toBe(75);
 document=editCompositionParameter(document,schema,{instanceId:id,parameter:'x',value:60,time:1.25,expectedRevision:document.revision});expect(document.instances[id].tracks.x.keyframes.map(frame=>frame.time)).toEqual([0,.75,1]);expect(at(1.25)).toBe(60);
 document=setCompositionKeyframe(document,schema,{instanceId:id,parameter:'x',time:3.25,value:70,expectedRevision:document.revision});expect(document.instances[id].tracks.x.keyframes).toHaveLength(3);expect(at(1.25)).toBe(70);
 expect(()=>editCompositionLoop(document,schema,{instanceId:id,parameter:'constructor',loop:{start:0,end:1,mode:'repeat'},expectedRevision:document.revision})).toThrow(/Unknown parameter/);
 const snapshot=structuredClone(document);expect(()=>editCompositionLoop(document,schema,{instanceId:id,parameter:'x',loop:{start:2,end:1,mode:'repeat'},expectedRevision:document.revision})).toThrow(/Invalid loop/);expect(document).toEqual(snapshot);
 document=editCompositionLoop(document,schema,{instanceId:id,parameter:'x',loop:null,expectedRevision:document.revision});expect(at(1.25)).toBe(100);
});
