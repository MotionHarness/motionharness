import {expect,it} from 'vitest';
import {defineComponent,defineComposition,discoverComposition,field,evaluateTimeRemap} from '@motionharness/sdk';
import {createCompositionDocument,editCompositionTimeRemap,editCompositionTiming} from '@motionharness/core/composition';
import {applyCompositionBatch} from '@motionharness/core/composition-commands';
import {graphKeyOperations,graphSourceSegment,graphValue,graphBezierSegment,graphRange,valueCurves,projectKeyframeMoveOperations,projectKeyframeRemoveOperations} from '../src/studio/value-graph.js';
import {cubicBezier} from '@motionharness/sdk/easing';
import {selectedKeyframeOccurrence,studioKeyframes} from '../src/studio/keyframe-index.js';

const Clip=defineComponent({id:'projection-clip',parameters:{x:field.number({label:'X',default:0,animatable:true,defaultAnimation:{keyframes:[{time:.5,value:10},{time:1.5,value:30},{time:2.5,value:50}]}})},component:()=>null});
const Scene=defineComponent({id:'projection-root',parameters:{a:field.component({label:'A',component:Clip,editableTiming:true}),b:field.component({label:'B',component:Clip,editableTiming:true})},component:()=>null});
const schema=discoverComposition(defineComposition({id:'projected',component:Scene,width:100,height:100,duration:6,fps:30}));
function fixture(){const document=createCompositionDocument(schema),root=document.instances[document.rootInstanceId],id=(root.values.a as {$instance:string}).$instance,sibling=(root.values.b as {$instance:string}).$instance;return {document,id,sibling};}

it('moves and edits a reverse occurrence in project seconds without retiming another clip',()=>{
 let {document,id,sibling}=fixture();document=editCompositionTimeRemap(document,schema,{instanceId:id,remap:{keyframes:[{time:0,value:0},{time:3,value:3},{time:6,value:0}]},expectedRevision:0});
 const curve=valueCurves(document,schema).find(curve=>curve.instanceId===id&&curve.label==='X')!,key=curve.keys.find(key=>key.localTime===.5&&key.time>3)!;
 const next=applyCompositionBatch(document,schema,{expectedRevision:document.revision,operations:graphKeyOperations(curve,key,5.2,18)});
 const changed=next.instances[id].tracks.x.keyframes.find(item=>item.id===key.keyframeId)!;expect(changed.time).toBeCloseTo(.8);expect(changed.value).toBe(18);
 expect(studioKeyframes(next,schema).some(item=>item.keyframeId===key.keyframeId&&Math.abs(item.time-5.2)<1e-8)).toBe(true);expect(next.instances[sibling]).toEqual(document.instances[sibling]);
 expect(graphSourceSegment(curve,4)?.start.localTime).toBe(1.5);
});
it('preserves source control ownership across forward and reverse occurrences',()=>{
 let {document,id}=fixture();document.instances[id].tracks.x.keyframes[0].easing=cubicBezier(.2,-.4,.8,1.4);
 document=editCompositionTimeRemap(document,schema,{instanceId:id,remap:{keyframes:[{time:0,value:0},{time:3,value:3},{time:6,value:0}]},expectedRevision:0});
 const curve=valueCurves(document,schema).find(curve=>curve.instanceId===id&&curve.label==='X')!;
 const forward=graphBezierSegment(curve,curve.keys[0],curve.keys[1])!,reverse=graphBezierSegment(curve,curve.keys[4],curve.keys[5])!;
 expect(forward.start.keyframeId).toBe(reverse.start.keyframeId);expect(reverse.startTime).toBe(5.5);expect(reverse.endTime).toBe(4.5);expect(reverse.controls).toEqual(forward.controls);
 expect(graphRange([curve],6).min).toBeLessThan(2);
});
it('does not draw cubic tangents across a nonlinear remap or hold',()=>{
 const {document,id}=fixture();
 for(const remap of [
  {keyframes:[{time:0,value:0,easing:'ease-in' as const},{time:3,value:3}]},
  {keyframes:[{time:0,value:0},{time:1,value:1},{time:2,value:1},{time:3,value:3}]},
 ]){
  const mapped=editCompositionTimeRemap(document,schema,{instanceId:id,remap,expectedRevision:0}),curve=valueCurves(mapped,schema).find(curve=>curve.instanceId===id&&curve.label==='X')!;
  expect(graphBezierSegment(curve,curve.keys[0],curve.keys[1])).toBeUndefined();
 }
});

it.each(['self','parent'] as const)('rejects short holds and easing changes between the old sampling points in the %s clock',owner=>{
 const {document,id}=fixture(),instanceId=owner==='self'?id:document.rootInstanceId;
 for(const keyframes of [
  [{time:0,value:0},{time:.75,value:.75},{time:.8,value:.85},{time:.85,value:.85},{time:.9,value:.9},{time:6,value:6}],
  [{time:0,value:0},{time:.75,value:.75,easing:'ease-in-out' as const},{time:.9,value:.9},{time:6,value:6}],
 ]){
  const mapped=editCompositionTimeRemap(document,schema,{instanceId,remap:{keyframes},expectedRevision:0});
  const curve=valueCurves(mapped,schema).find(curve=>curve.instanceId===id&&curve.label==='X')!;
  expect(graphBezierSegment(curve,curve.keys[0],curve.keys[1])).toBeUndefined();
  expect(graphBezierSegment(curve,curve.keys[1],curve.keys[2])).toBeDefined();
 }
});

it('anchors a held-key move to the chosen occurrence rather than the display boundary',()=>{
 let {document,id}=fixture();document=editCompositionTimeRemap(document,schema,{instanceId:id,remap:{keyframes:[{time:0,value:0},{time:1,value:1.5},{time:3,value:1.5},{time:6,value:3}]},expectedRevision:0});
 const curve=valueCurves(document,schema).find(curve=>curve.instanceId===id&&curve.label==='X')!,held=curve.keys.find(key=>key.localTime===1.5)!;
 const chosen={...held,occurrenceTime:2.5};const operations=graphKeyOperations(curve,chosen,4,30);
 expect(operations[0]).toMatchObject({operation:'move',delta:1.5,keys:[{occurrenceTime:2.5}]});
 const next=applyCompositionBatch(document,schema,{expectedRevision:document.revision,operations});expect(next.instances[id].tracks.x.keyframes.find(key=>key.id===held.keyframeId)!.time).toBe(2);
 expect(selectedKeyframeOccurrence(curve.keys,{...held,occurrenceTime:2.5})?.time).toBe(2.5);
});

it('keeps clipped mapped keys projected and editable on the same project ruler',()=>{
 let {document,id}=fixture();document=editCompositionTimeRemap(document,schema,{instanceId:id,remap:{keyframes:[{time:0,value:0},{time:3,value:6}]},expectedRevision:0});
 document=editCompositionTiming(document,schema,{instanceId:id,timing:{start:1,duration:3},expectedRevision:document.revision});
 const sourceId=document.instances[id].tracks.x.keyframes[0].id,before=studioKeyframes(document,schema).find(key=>key.keyframeId===sourceId)!;
 const trimmed=editCompositionTiming(document,schema,{instanceId:id,timing:{start:2,offset:1,duration:2},expectedRevision:document.revision});
 const curve=valueCurves(trimmed,schema).find(curve=>curve.instanceId===id&&curve.label==='X')!,key=curve.keys.find(key=>key.keyframeId===sourceId)!;
 expect(key.time).toBeCloseTo(before.time);expect(key.time).toBeLessThan(trimmed.instances[id].timing.start);
 const moved=applyCompositionBatch(trimmed,schema,{expectedRevision:trimmed.revision,operations:graphKeyOperations(curve,key,key.time+.1,12)});
 expect(moved.instances[id].tracks.x.keyframes.find(item=>item.id===sourceId)!.value).toBe(12);
});

it('samples native time-map slices with the SDK evaluator instead of the parent easing alone',()=>{
 let {document,id}=fixture();document=editCompositionTimeRemap(document,schema,{instanceId:id,remap:{keyframes:[{id:'a',time:0,value:0,easing:'ease-in'},{id:'b',time:3,value:6}]},expectedRevision:0});
 const split=applyCompositionBatch(document,schema,{expectedRevision:document.revision,operations:[{type:'time-remap/retime',operation:'add',instanceId:id,time:1,timeSpace:'project'}]});
 expect(split.instances[id].timeRemap!.keyframes.some(key=>key.curveSlice)).toBe(true);
 const curve=valueCurves(split,schema).find(curve=>curve.instanceId===id&&curve.label==='时间重映射')!;
 for(const time of [.25,.75,1.25,2,2.8])expect(graphValue(curve,time)).toBeCloseTo(evaluateTimeRemap(time,document.instances[id].timeRemap),10);
});

it('uses shared native move bounds after trimming and rejects mixing clock and picture keys',()=>{
 let {document,id}=fixture();document=editCompositionTimeRemap(document,schema,{instanceId:id,remap:{keyframes:[{id:'outside-left',time:.5,value:.5},{id:'left',time:1,value:1},{id:'inside',time:1.5,value:1.5},{id:'right',time:2,value:2},{id:'outside-right',time:2.5,value:2.5}]},expectedRevision:0});
 document=editCompositionTiming(document,schema,{instanceId:id,timing:{start:2,offset:1,duration:1},expectedRevision:document.revision});
 const reference={instanceId:id,channel:'time-remap' as const,keyframeId:'inside',occurrenceTime:2.5};
 expect(projectKeyframeMoveOperations(document,schema,[{...reference,keyframeId:'left',occurrenceTime:2}],.1)[0]).toMatchObject({operation:'move',time:2.1});
 const operations=projectKeyframeMoveOperations(document,schema,[reference],.2);expect(operations).toEqual([{type:'time-remap/retime',operation:'move',instanceId:id,keyframeId:'inside',time:2.7,timeSpace:'project'}]);
 const next=applyCompositionBatch(document,schema,{expectedRevision:document.revision,operations});expect(next.instances[id].timeRemap!.keyframes.find(key=>key.id==='inside')!.time).toBeCloseTo(1.7);expect(next.instances[id].timing.duration).toBeCloseTo(1.2);
 expect(()=>projectKeyframeMoveOperations(document,schema,[reference,{instanceId:id,parameter:'x',keyframeId:document.instances[id].tracks.x.keyframes[0].id}],.1)).toThrow(/分别选择/);
});

it('orders multiple native moves using the shared retime rules before submitting one batch',()=>{
 let {document,id}=fixture();document=editCompositionTimeRemap(document,schema,{instanceId:id,remap:{keyframes:[{id:'start',time:0,value:0},{id:'one',time:1,value:1},{id:'two',time:2,value:2},{id:'end',time:6,value:6}]},expectedRevision:0});
 const keys=[{instanceId:id,channel:'time-remap' as const,keyframeId:'one',occurrenceTime:1},{instanceId:id,channel:'time-remap' as const,keyframeId:'two',occurrenceTime:2}];
 const operations=projectKeyframeMoveOperations(document,schema,keys,1.5);expect(projectKeyframeMoveOperations(document,schema,[...keys].reverse(),1.5)).toEqual(operations);const next=applyCompositionBatch(document,schema,{expectedRevision:document.revision,operations});
 expect(next.instances[id].timeRemap!.keyframes.map(key=>[key.id,key.time])).toEqual([['start',0],['one',2.5],['two',3.5],['end',7.5]]);
});

it('routes speed-point deletion through exact slice merging and protects clip endpoints',()=>{
 let {document,id,sibling}=fixture();document=editCompositionTimeRemap(document,schema,{instanceId:id,remap:{keyframes:[{id:'start',time:0,value:0,easing:'sine-in-out'},{id:'end',time:6,value:6}]},expectedRevision:0});
 const original=document;
 document=applyCompositionBatch(document,schema,{expectedRevision:document.revision,operations:[{type:'time-remap/retime',operation:'add',instanceId:id,time:1},{type:'time-remap/retime',operation:'add',instanceId:id,time:2}]});
 const key=document.instances[id].timeRemap!.keyframes.find(key=>key.time===1)!;
 const operations=projectKeyframeRemoveOperations(document,schema,[{instanceId:id,channel:'time-remap',keyframeId:key.id}],1);
 expect(operations[0]).toMatchObject({type:'time-remap/retime',operation:'remove'});
 const next=applyCompositionBatch(document,schema,{expectedRevision:document.revision,operations});
 for(const time of [.25,.75,1.25,2,4])expect(evaluateTimeRemap(time,next.instances[id].timeRemap)).toBeCloseTo(evaluateTimeRemap(time,original.instances[id].timeRemap),10);
 expect(next.instances[sibling]).toEqual(original.instances[sibling]);
 expect(()=>projectKeyframeRemoveOperations(next,schema,[{instanceId:id,channel:'time-remap',keyframeId:'start'}],0)).toThrow(/端点/);
});

it('samples signed source and parameter rates through reversed, frozen and stretched clocks',()=>{
 let {document,id}=fixture();
 document=editCompositionTimeRemap(document,schema,{instanceId:id,expectedRevision:0,remap:{keyframes:[{time:0,value:0},{time:1,value:2},{time:2,value:2},{time:4,value:0}]}});
 const curves=valueCurves(document,schema).filter(c=>c.instanceId===id);
 expect(curves.find(c=>c.label==='X')!.rates!([0.4,1.5,2.25,3.25,4.5])).toEqual([40,0,-20,-20,0]);
 expect(curves.find(c=>c.retime)!.rates!([0.4,1.5,2.25,3.25,4.5])).toEqual([2,0,-1,-1,0]);
});
