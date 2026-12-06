import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import * as kernel from '../src/composition/edit-kernel.js';
import { defineComponent, defineComposition, discoverComposition, field, Instance, useTime, type InstanceReference } from '@motionharness/sdk';
import { editCompositionTimeRemap, createCompositionDocument, changeCompositionTimeRange, compositionTimeRanges, editCompositionTiming, instanceLocalTime, validateCompositionDocument, projectTimeIntervals, projectTimeIntervalsBatch } from '../src/composition/document.js';
import { CompositionView } from '../src/composition/runtime.js';
import { listCompositionKeyframes } from '../src/composition/keyframe-selection.js';
function fixture() {
  const Leaf=defineComponent({id:'leaf',parameters:{x:field.number({label:'X',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:2,value:100}]}})},component:({x})=>createElement('b',{'data-x':x,'data-time':useTime()},'leaf')});
  const Inner=defineComponent({id:'inner',parameters:{leaf:field.component({label:'Leaf',component:Leaf,timing:{start:.5,duration:4}})},component:({leaf})=>createElement(Instance,{value:leaf})});
  const Group=defineComponent({id:'group',parameters:{inner:field.component({label:'Inner',component:Inner,timing:{start:1,duration:6}})},component:({inner})=>createElement(Instance,{value:inner})});
  const Root=defineComponent({id:'root',parameters:{group:field.component({label:'Group',component:Group,timing:{start:1,duration:8}})},component:({group})=>createElement(Instance,{value:group})});
  const composition=defineComposition({id:'test',component:Root,width:100,height:100,duration:12,fps:30}),schema=discoverComposition(composition),document=createCompositionDocument(schema);
  const group=(document.instances[document.rootInstanceId].values.group as InstanceReference).$instance,inner=(document.instances[group].values.inner as InstanceReference).$instance,leaf=(document.instances[inner].values.leaf as InstanceReference).$instance;
  const render=(doc= document,time=3.5)=>renderToStaticMarkup(createElement(CompositionView,{composition,schema,document:doc,time}));
  return {composition,schema,document,group,inner,leaf,render};
}
describe('layer time windows',()=>{
 it('moves a nested group once, preserving every descendant local key and source clock',()=>{
  const {document,schema,group,inner,leaf,render}=fixture();
  const timing=changeCompositionTimeRange(document,schema,group,'move',2);
  const next=editCompositionTiming(document,schema,{instanceId:group,timing,expectedRevision:0});
  expect(compositionTimeRanges(next,schema).get(leaf)?.start).toBe(3.5);
  expect(next.instances[inner]).toEqual(document.instances[inner]);expect(next.instances[leaf]).toEqual(document.instances[leaf]);
  expect(listCompositionKeyframes(next,schema).map(k=>k.time)).toEqual(listCompositionKeyframes(document,schema).map(k=>k.time!+1));
  expect(render(next,4.5)).toBe(render(document,3.5));
 });
 it('left trims a group without moving child ranges or resampling numeric and procedural animation',()=>{
  const {document,schema,group,leaf,render}=fixture();
  const timing=changeCompositionTimeRange(document,schema,group,'start',3);
  expect(timing).toEqual({start:3,duration:6,offset:2});
  const next=editCompositionTiming(document,schema,{instanceId:group,timing,expectedRevision:0});
  expect(instanceLocalTime(next,schema,leaf,3.5)).toBe(instanceLocalTime(document,schema,leaf,3.5));
  expect(render(next,3.5)).toBe(render(document,3.5));expect(render(next,2.75)).toBe('');
  expect(listCompositionKeyframes(next,schema)).toEqual(listCompositionKeyframes(document,schema));
  const range=compositionTimeRanges(next,schema).get(leaf)!;expect(range.start).toBe(2.5);expect(range.visibleStart).toBe(3);
  const restored=editCompositionTiming(next,schema,{instanceId:group,timing:changeCompositionTimeRange(next,schema,group,'start',1),expectedRevision:1});
  expect(restored.instances[group].timing).toEqual(document.instances[group].timing);
 });
 it('right trims only the visible window and reveals retained keys when extended again',()=>{
  const {document,schema,group,leaf,render}=fixture();
  const next=editCompositionTiming(document,schema,{instanceId:group,timing:changeCompositionTimeRange(document,schema,group,'end',3),expectedRevision:0});
  expect(next.instances[leaf]).toEqual(document.instances[leaf]);expect(render(next,3.5)).toBe('');
  expect(compositionTimeRanges(next,schema).get(leaf)).toMatchObject({start:2.5,end:6.5,visibleEnd:3});
  const extended=editCompositionTiming(next,schema,{instanceId:group,timing:changeCompositionTimeRange(next,schema,group,'end',9),expectedRevision:1});
  expect(render(extended,3.5)).toBe(render(document,3.5));
 });
 it('preserves explicit timing locks, rejects invalid offsets without changing the original',()=>{
  const {document,schema,group}=fixture();
  const next=editCompositionTiming(document,schema,{instanceId:group,timing:changeCompositionTimeRange(document,schema,group,'start',2),expectedRevision:0});
  schema.components.root.parameters.group.editableTiming=false;
  expect(compositionTimeRanges(document,schema).get(group)?.editable).toBe(false);
  expect(()=>editCompositionTiming(document,schema,{instanceId:group,timing:{start:2},expectedRevision:0})).toThrow(/not editable/);
  const invalid=structuredClone(document);invalid.instances[group].timing.offset=NaN;
  expect(()=>validateCompositionDocument(invalid,schema)).toThrow(/timing/);
 });
});

it('keeps move and trim available after a parent has been slowed, with projected keys following',()=>{
 const {document,schema,group,leaf,render}=fixture(),root=document.rootInstanceId;
 const mapped=editCompositionTimeRemap(document,schema,{instanceId:root,remap:{keyframes:[{id:'r0',time:0,value:0,easing:'linear'},{id:'r1',time:12,value:6,easing:'linear'}]},expectedRevision:0});
 const range=compositionTimeRanges(mapped,schema).get(group)!;expect(range.editable).toBe(true);
 const moved=editCompositionTiming(mapped,schema,{instanceId:group,timing:changeCompositionTimeRange(mapped,schema,group,'move',3,range.intervals![0]),expectedRevision:mapped.revision});
 const before=listCompositionKeyframes(mapped,schema).filter(key=>key.instanceId===leaf),after=listCompositionKeyframes(moved,schema).filter(key=>key.instanceId===leaf);
 expect(after.map(key=>key.time)).toEqual(before.map(key=>key.time!+1));
 const trimmed=editCompositionTiming(mapped,schema,{instanceId:group,timing:changeCompositionTimeRange(mapped,schema,group,'start',3,range.intervals![0]),expectedRevision:mapped.revision});
 expect(render(trimmed,6)).toBe(render(mapped,6));expect(trimmed.instances[leaf]).toEqual(mapped.instances[leaf]);
});
it('trims the correct source edge of a reversed parent occurrence without shifting animation samples',()=>{
 const {document,schema,group,leaf}=fixture(),root=document.rootInstanceId;
 const mapped=editCompositionTimeRemap(document,schema,{instanceId:root,remap:{keyframes:[{id:'r0',time:0,value:12,easing:'linear'},{id:'r1',time:12,value:0,easing:'linear'}]},expectedRevision:0});
 const range=compositionTimeRanges(mapped,schema).get(group)!;
 const left=changeCompositionTimeRange(mapped,schema,group,'start',4,range.intervals![0]);expect(left).toEqual({start:1,duration:7});
 const right=changeCompositionTimeRange(mapped,schema,group,'end',10,range.intervals![0]);expect(right).toEqual({start:2,duration:7,offset:1});
 const trimmed=editCompositionTiming(mapped,schema,{instanceId:group,timing:right,expectedRevision:mapped.revision});
 expect(instanceLocalTime(trimmed,schema,leaf,6)).toBe(instanceLocalTime(mapped,schema,leaf,6));
});

it('trims from declared source boundaries rather than the parent-clipped visible boundaries',()=>{
 const {document,schema,group}=fixture();document.settings.duration=4;document.instances[group].timing={start:-2,duration:20};
 const mapped=editCompositionTimeRemap(document,schema,{instanceId:document.rootInstanceId,remap:{keyframes:[{id:'r0',time:0,value:0,easing:'linear'},{id:'r1',time:4,value:8,easing:'linear'}]},expectedRevision:0});
 const hit=compositionTimeRanges(mapped,schema).get(group)!.intervals![0];
 expect(changeCompositionTimeRange(mapped,schema,group,'start',1,hit)).toEqual({start:2,duration:16,offset:4});
 expect(changeCompositionTimeRange(mapped,schema,group,'end',3,hit)).toEqual({start:-2,duration:8});
});

it('matches single projections in batch order for nested reverse, held and clipped clocks', () => {
 const {document,schema,group,inner,leaf}=fixture();
 const mapped=editCompositionTimeRemap(document,schema,{instanceId:group,remap:{keyframes:[{time:0,value:0},{time:2,value:6},{time:4,value:6},{time:8,value:0}]},expectedRevision:0});
 const nested=editCompositionTimeRemap(mapped,schema,{instanceId:inner,remap:{keyframes:[{time:0,value:4,easing:'step-start'},{time:2,value:2},{time:6,value:0}]},expectedRevision:mapped.revision});
 const requests=[group,inner,leaf].flatMap(instanceId=>[false,true].flatMap(inputSpace=>[false,true].flatMap(includeInactive=>[
  {instanceId,start:2,inputSpace,includeInactive},
  {instanceId,start:-Number.MAX_VALUE,end:Number.MAX_VALUE,inputSpace,includeInactive},
  {instanceId,start:1000,end:2000,inputSpace,includeInactive},
 ])));
 expect(projectTimeIntervalsBatch(nested,schema,requests)).toEqual(requests.map(({instanceId,start,end,inputSpace,includeInactive})=>projectTimeIntervals(nested,schema,instanceId,start,end,inputSpace,includeInactive)));
 expect(projectTimeIntervalsBatch(nested,schema,[])).toEqual([]);
 expect(()=>projectTimeIntervalsBatch(nested,schema,[{instanceId:leaf,start:0},{instanceId:'missing',start:0}])).toThrow(/Unknown instance/);
 expect(()=>projectTimeIntervalsBatch(nested,schema,[{instanceId:leaf,start:NaN}])).toThrow(/number/);
});

it('uses one stateless kernel request for every mapped descendant and none for linear clocks', () => {
 const {document,schema,group}=fixture();
 const mapped=editCompositionTimeRemap(document,schema,{instanceId:document.rootInstanceId,remap:{keyframes:[{time:0,value:12},{time:12,value:0}]},expectedRevision:0});
 const calls=vi.spyOn(kernel,'kernelCall');
 try {
  compositionTimeRanges(document,schema);expect(calls).not.toHaveBeenCalled();
  compositionTimeRanges(mapped,schema);expect(calls).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({operation:'projectTimeIntervalsBatch',requests:expect.arrayContaining([expect.objectContaining({instanceId:group,inputSpace:true})])}));
 } finally {calls.mockRestore();}
});

it('prepares a range gesture once and preserves the base snapshot across repeated move and trim positions', () => {
 const {document,schema,group}=fixture();
 const mapped=editCompositionTimeRemap(document,schema,{instanceId:document.rootInstanceId,remap:{keyframes:[{time:0,value:12},{time:12,value:0}]},expectedRevision:0});
 const before=structuredClone(mapped),range=compositionTimeRanges(mapped,schema).get(group)!,hit=range.intervals![0];
 const calls=vi.spyOn(kernel,'kernelCall');
 try{
  const change=(mode:'move'|'start'|'end',at:number)=>changeCompositionTimeRange(mapped,schema,group,mode,at,hit,range);
  expect(change('move',4)).toEqual({start:0,duration:8});
  expect(change('move',5)).toEqual({start:-1,duration:8});
  expect(change('start',4)).toEqual({start:1,duration:7});
  expect(change('end',10)).toEqual({start:2,duration:7,offset:1});
  expect(calls.mock.calls.filter(([input])=>input.operation==='projectTimeIntervalsBatch')).toHaveLength(0);
  expect(()=>change('move',NaN)).toThrow(/not editable/);
  expect(mapped).toEqual(before);
 }finally{calls.mockRestore();}
});
