import { expect, it } from 'vitest';
import { defineComponent, defineComposition, discoverComposition, field, cubicBezier } from '@motionharness/sdk';
import { createCompositionDocument, editCompositionKeyframe, removeCompositionKeyframe, validateCompositionDocument } from '../src/composition/document.js';
import { editCompositionKeyframeSelection, resolveCompositionKeyframeSelection, listCompositionKeyframes, listCompositionKeyframeData } from '../src/composition/keyframe-selection.js';

const value=()=>field.number({label:'Value',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:10}]}});
const child=defineComponent({id:'child',parameters:{x:value(),y:value()},component:()=>null});
const schema=discoverComposition(defineComposition({id:'test',width:100,height:100,fps:30,duration:4,component:defineComponent({id:'root',parameters:{items:field.componentList({label:'Items',component:child,initialItems:[{},{}],timing:{start:1},editableTiming:true})},component:()=>null})}));
function fixture(){const document=createCompositionDocument(schema),ownerId=document.rootInstanceId,id=(document.instances[ownerId].values.items as {$instance:string}[])[0].$instance;const keys=['x','y'].map(parameter=>({instanceId:id,parameter,keyframeId:document.instances[id].tracks[parameter].keyframes[1].id}));return {document,ownerId,id,keys};}
it('returns independently owned keys from one validated snapshot',()=>{
 const {document}=fixture(),result=listCompositionKeyframeData(document,schema);
 expect(result).toEqual({keys:listCompositionKeyframes(document,schema)});
 const untouched=structuredClone(result);result.keys[0].value=999;
 expect(listCompositionKeyframeData(document,schema)).toEqual(untouched);
 const invalid=structuredClone(document);invalid.instances[invalid.rootInstanceId].componentId='missing';
 expect(()=>listCompositionKeyframeData(invalid,schema)).toThrow();
});
it('selects and moves only explicit keys, including keys sharing an instance and time',()=>{
 const {document,id,keys}=fixture();
 expect(resolveCompositionKeyframeSelection(document,{keys:[keys[0],keys[0]]},schema)).toEqual([keys[0]]);
 const moved=editCompositionKeyframeSelection(document,schema,{operation:'move',keys:[keys[0]],delta:10,expectedRevision:0});
 expect(moved.instances[id].tracks.x.keyframes[1]).toEqual({...document.instances[id].tracks.x.keyframes[1],time:3});
 expect(moved.instances[id].tracks.y).toEqual(document.instances[id].tracks.y);
 const direct=editCompositionKeyframe(document,schema,{...keys[0],time:2.5,expectedRevision:0});
 expect(direct.instances[id].tracks.x.keyframes[1].time).toBe(1.5);
 expect(direct.instances[id].tracks.y).toEqual(document.instances[id].tracks.y);
});
it('scales explicit multi-selection in project time and respects loop policy',()=>{
 const {document,id,keys}=fixture();document.instances[id].tracks.x.loop={start:0,end:1,mode:'repeat'};
 const scaled=editCompositionKeyframeSelection(document,schema,{operation:'scale',keys,anchor:1,factor:.5,expectedRevision:0});
 for(const parameter of ['x','y'])expect(scaled.instances[id].tracks[parameter].keyframes[1]).toEqual({...document.instances[id].tracks[parameter].keyframes[1],time:.5});
 expect(scaled.instances[id].tracks.x.loop).toEqual({start:0,end:1,mode:'repeat'});
 const all=listCompositionKeyframes(document,schema).filter(k=>k.instanceId===id);
 const looped=editCompositionKeyframeSelection(document,schema,{operation:'scale',keys:all,anchor:1,factor:.5,scaleLoopRanges:true,expectedRevision:0});
 expect(looped.instances[id].tracks.x.loop?.end).toBe(.5);
 for(const factor of [0,-1,Infinity,NaN])expect(()=>editCompositionKeyframeSelection(document,schema,{operation:'scale',keys:all,anchor:1,factor,expectedRevision:0})).toThrow();
 expect(()=>editCompositionKeyframeSelection(document,schema,{operation:'scale',keys:[keys[0]],anchor:1,factor:.5,scaleLoopRanges:true,expectedRevision:0})).toThrow(/every key/);
 const before=structuredClone(document);
 expect(()=>editCompositionKeyframeSelection(document,schema,{operation:'move',keys,delta:-1,expectedRevision:0})).toThrow(/collide/);
 expect(document).toEqual(before);
 const eased=editCompositionKeyframeSelection(document,schema,{operation:'easing',keys,easing:cubicBezier(.3,0,.7,1),expectedRevision:0});
 for(const parameter of ['x','y'])expect(eased.instances[id].tracks[parameter].keyframes[1].easing).toEqual(cubicBezier(.3,0,.7,1));
});
it('multi-instance moves keep relative timing and complete deletion samples static values',()=>{
 const {document,id,keys,ownerId}=fixture(),second=(document.instances[ownerId].values.items as {$instance:string}[])[1].$instance;
 const another={instanceId:second,parameter:'x',keyframeId:document.instances[second].tracks.x.keyframes[0].id};
 const moved=editCompositionKeyframeSelection(document,schema,{operation:'move',keys:[keys[0],another],delta:.25,expectedRevision:0});expect(moved.instances[id].tracks.x.keyframes[1].time).toBe(1.25);expect(moved.instances[second].tracks.x.keyframes[0].time).toBe(.25);
 const all=document.instances[id].tracks.x.keyframes.map(frame=>({instanceId:id,parameter:'x',keyframeId:frame.id}));const removed=editCompositionKeyframeSelection(document,schema,{operation:'remove',keys:all,time:1.5,expectedRevision:0});expect(removed.instances[id].tracks.x).toBeUndefined();expect(removed.instances[id].values.x).toBe(5);
});
it('edits stored values independently without remapping loop time',()=>{
 const {document,id,keys}=fixture();document.instances[id].tracks.x.loop={start:0,end:.5,mode:'repeat'};const before=structuredClone(document.instances[id].tracks.x.keyframes[1]);
 const next=editCompositionKeyframe(document,schema,{...keys[0],value:42,expectedRevision:0});expect(next.instances[id].tracks.x.keyframes[1]).toEqual({...before,value:42});expect(next.instances[id].tracks.y.keyframes[1].value).toBe(10);
 expect(()=>editCompositionKeyframe(document,schema,{...keys[0],value:'invalid',expectedRevision:0})).toThrow();expect(document.instances[id].tracks.x.keyframes[1]).toEqual(before);
});
it('rejects removed grouping commands and metadata without silently migrating a project',()=>{
 const {document,id,keys}=fixture();const run=(request:unknown)=>editCompositionKeyframeSelection(document,schema,request as Parameters<typeof editCompositionKeyframeSelection>[2]);
 for(const operation of ['group','ungroup'])expect(()=>run({operation,keys,expectedRevision:0})).toThrow(/Unknown keyframe selection operation/);
 expect(()=>run({operation:'move',groupIds:['old'],delta:1,expectedRevision:0})).toThrow(/groupIds/);
 expect(()=>run({operation:'paste',time:2,keyframes:[{instanceId:id,parameter:'x',offset:0,value:1,easing:'linear',groupId:'old'}],expectedRevision:0})).toThrow(/Unknown keyframe snapshot field/);
 const legacy=structuredClone(document);Object.assign(legacy.instances[id].tracks.x.keyframes[0],{groupId:'old'});
 expect(()=>validateCompositionDocument(legacy,schema)).toThrow(/Unknown keyframe field/);
 expect(legacy.instances[id].tracks.x.keyframes[0]).toHaveProperty('groupId','old');
});
it('rejects invalid active tracks on computed outputs through every key edit route',()=>{
 const {document,id,keys}=fixture(),readonlySchema=structuredClone(schema);readonlySchema.components.child.outputs={computedX:{parameter:'x'}};
 expect(()=>editCompositionKeyframe(document,readonlySchema,{...keys[0],value:9,expectedRevision:0})).toThrow(/Computed output cannot have an active keyframe track/);
 expect(()=>removeCompositionKeyframe(document,readonlySchema,{...keys[0],time:2,expectedRevision:0})).toThrow(/Computed output cannot have an active keyframe track/);
 expect(()=>editCompositionKeyframeSelection(document,readonlySchema,{keys:[keys[0]],operation:'move',delta:.2,expectedRevision:0})).toThrow(/Computed output cannot have an active keyframe track/);
 expect(document.instances[id].tracks.x.keyframes[1].value).toBe(10);
});
