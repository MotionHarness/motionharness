import { expect, it } from 'vitest';
import { defineComponent, defineComposition, discoverComposition, field } from '@motionharness/sdk';
import { createCompositionDocument, editCompositionKeyframe, editCompositionTiming, editCompositionTimeRemap } from '@motionharness/core/composition';
import { listCompositionKeyframes } from '@motionharness/core/composition-keyframes';
import * as keyframeApi from '@motionharness/core/composition-keyframes';
import { studioKeyframes,studioKeyframeIndex,localKeyframes } from '../src/studio/keyframe-index.js';
import { valueCurves } from '../src/studio/value-graph.js';
import { editCompositionMarkers } from '@motionharness/core/composition-markers';
import { instanceTree } from '../src/studio/instance-tree.js';
import { vi } from 'vitest';
const child=defineComponent({id:'indexed-child',parameters:{x:field.number({label:'X',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:10}]}})},component:()=>null});
const root=defineComponent({id:'indexed-root',parameters:{child:field.component({label:'Child',component:child,timing:{start:2},editableTiming:true})},component:()=>null});
const schema=discoverComposition(defineComposition({id:'index',component:root,width:100,height:100,fps:30,duration:10}));
it('shares unchanged snapshots and invalidates edits, drafts, undo and replacement contracts',()=>{
 const doc=createCompositionDocument(schema),first=studioKeyframes(doc,schema);
 expect(studioKeyframes(doc,schema)).toBe(first);expect(first.map(({occurrenceId,...key})=>key)).toEqual(listCompositionKeyframes(doc,schema));expect(first.map(k=>k.time)).toEqual([2,3]);
 const key=first[1],edited=editCompositionKeyframe(doc,schema,{...key,value:20,expectedRevision:doc.revision});
 expect(studioKeyframes(edited,schema)[1].value).toBe(20);expect(studioKeyframes(doc,schema)).toBe(first);
 const draft=structuredClone(doc);draft.instances[key.instanceId].tracks.x.keyframes[1].value=30;
 expect(studioKeyframes(draft,schema)[1].value).toBe(30);expect(studioKeyframes(doc,schema)[1].value).toBe(10);
 expect(studioKeyframes(doc,structuredClone(schema))).not.toBe(first);
 const moved=editCompositionTiming(doc,schema,{instanceId:key.instanceId,timing:{start:4},expectedRevision:doc.revision});
 expect(studioKeyframes(moved,schema).map(k=>k.time)).toEqual([4,5]);
 // Public Core listing still gives independent mutable copies to callers.
 const publicKeys=listCompositionKeyframes(doc,schema);publicKeys[1].value=999;expect(studioKeyframes(doc,schema)[1].value).toBe(10);
});
it('shares one validated response between source keys, projected keys and curves',()=>{
 const doc=createCompositionDocument(schema),read=vi.spyOn(keyframeApi,'listCompositionKeyframeData');
 try{
  const index=studioKeyframeIndex(doc,schema),id=index.sourceKeys[0].instanceId;
  expect(studioKeyframes(doc,schema)).toBe(index.keys);
  expect(localKeyframes(doc,schema,id).map(key=>key.time)).toEqual([0,1]);
  expect(valueCurves(doc,schema)[0].keys.map(key=>key.time)).toEqual([2,3]);
  expect(read).toHaveBeenCalledOnce();
  const draft=structuredClone(doc);draft.instances[id].tracks.x.keyframes[1].value=25;
  expect(valueCurves(draft,schema)[0].keys[1].scalar).toBe(25);expect(read).toHaveBeenCalledTimes(2);
  expect(studioKeyframeIndex(doc,schema)).toBe(index);
 }finally{read.mockRestore();}
});
it('retains animation indexes for annotation-only edits while timing and values still invalidate them',()=>{
 const doc=createCompositionDocument(schema),index=studioKeyframeIndex(doc,schema),tree=instanceTree(doc,schema);
 const marked=editCompositionMarkers(doc,schema,{operation:'upsert',markers:[{id:'note',timeSpace:'project',start:3,label:'Cut'}],expectedRevision:doc.revision});
 expect(studioKeyframeIndex(marked,schema)).toBe(index);expect(instanceTree(marked,schema)).toBe(tree);
 const next=structuredClone(marked);next.markerTypes={'#ff0000':'Section'};next.revision++;
 expect(studioKeyframeIndex(next,schema)).toBe(index);
 const key=index.keys[1],edited=editCompositionKeyframe(next,schema,{...key,value:42,expectedRevision:next.revision});
 expect(studioKeyframeIndex(edited,schema)).not.toBe(index);expect(studioKeyframes(edited,schema)[1].value).toBe(42);
 const renamed=structuredClone(marked);renamed.instances[key.instanceId].name='Renamed';renamed.revision++;
 expect(instanceTree(renamed,schema)).not.toBe(tree);
});

it.each([false,true])('reuses keyframe positions and layer names while trimming, including mapped clocks (%s)',mapped=>{
 let document=createCompositionDocument(schema);
 if(mapped)document=editCompositionTimeRemap(document,schema,{instanceId:document.rootInstanceId,remap:{keyframes:[{time:0,value:0},{time:4,value:4},{time:6,value:4},{time:10,value:0}]},expectedRevision:document.revision});
 const index=studioKeyframeIndex(document,schema),tree=instanceTree(document,schema),id=(document.instances[document.rootInstanceId].values.child as {$instance:string}).$instance;
 const read=vi.spyOn(keyframeApi,'listCompositionKeyframeData');
 try{
  for(const timing of [{start:2,duration:1},{start:3,offset:1,duration:2},{start:1,offset:-1,duration:6}]){
   const draft={...document,instances:{...document.instances,[id]:{...document.instances[id],timing}}};
   expect(studioKeyframeIndex(draft,schema)).toBe(index);
   expect(index.sourceKeys).toEqual(listCompositionKeyframes(draft,schema));
   expect(instanceTree(draft,schema)).toBe(tree);
  }
  expect(read).not.toHaveBeenCalled();
  const moved={...document,instances:{...document.instances,[id]:{...document.instances[id],timing:{start:3,duration:2}}}};
  expect(studioKeyframeIndex(moved,schema)).not.toBe(index);
  expect(instanceTree(moved,schema)).toBe(tree);
  expect(studioKeyframeIndex(moved,schema).sourceKeys).toEqual(listCompositionKeyframes(moved,schema));
 }finally{read.mockRestore();}
});
