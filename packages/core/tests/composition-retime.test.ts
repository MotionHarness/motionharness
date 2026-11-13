import {expect,it} from 'vitest';
import {defineComponent,defineComposition,discoverComposition,evaluateTimeRemap,field,type CopiedKeyframe,type InstanceReference,NAMED_EASINGS} from '@motionharness/sdk';
import {applyCompositionBatch} from '../src/composition/batch.js';
import {compositionRetimeModel,createCompositionDocument,editCompositionKeyframe,editCompositionTimeRemap,instanceLocalTime,projectTimeIntervals,retimeCompositionTime,validateCompositionDocument} from '../src/composition/document.js';
import {editCompositionKeyframeSelection,listCompositionKeyframes} from '../src/composition/keyframe-selection.js';
const Item=defineComponent({id:'retime-item',parameters:{x:field.number({label:'X',default:0,animatable:true,defaultAnimation:{keyframes:[{time:2,value:20}]}})},component:()=>null});
const Root=defineComponent({id:'retime-root',parameters:{items:field.componentList({label:'Items',component:Item,initialItems:[{},{}]})},component:()=>null});
const schema=discoverComposition(defineComposition({id:'retime-test',component:Root,width:100,height:100,fps:30,duration:4}));
const fixture=()=>{const doc=createCompositionDocument(schema);const refs=doc.instances[doc.rootInstanceId].values.items as InstanceReference[];return {doc,root:doc.rootInstanceId,id:refs[0].$instance,sibling:refs[1].$instance};};

it('keeps model reads pure and uses one atomic operation for implicit first-segment speed',()=>{
 const {doc,root}=fixture(),before=structuredClone(doc),model=compositionRetimeModel(doc,schema,root);
 expect(doc).toEqual(before);expect(model.points.map(point=>point.keyId)).toEqual([undefined,undefined]);expect(model.segments[0]).toMatchObject({percent:100,constant:true,editable:true});
 const next=retimeCompositionTime(doc,schema,{instanceId:root,operation:'speed',percent:50,expectedRevision:0});
 expect(next.settings.duration).toBe(8);expect(next.revision).toBe(1);expect(next.version).toBe(2);expect(compositionRetimeModel(next,schema,root).segments[0].percent).toBe(50);
 const ensured=retimeCompositionTime(next,schema,{instanceId:root,operation:'ensure',expectedRevision:1});expect(ensured.instances).toEqual(next.instances);
});

it('SDK playback and WASM projections agree after exact subdivisions of every easing',()=>{
 for(const easing of [...NAMED_EASINGS,{type:'cubic-bezier' as const,x1:1/3,y1:1,x2:2/3,y2:-4/3}]){
  const {doc,root}=fixture();const before=editCompositionTimeRemap(doc,schema,{instanceId:root,remap:{keyframes:[{id:'a',time:0,value:0,easing},{id:'b',time:4,value:4,easing:'linear'}]},expectedRevision:0});
  let after=before;for(const time of [.37,1.3,2.75])after=retimeCompositionTime(after,schema,{instanceId:root,operation:'add',time,expectedRevision:after.revision});
  for(let index=0;index<=128;index++){
   const time=index/32,original=evaluateTimeRemap(time,before.instances[root].timeRemap),sample=evaluateTimeRemap(time,after.instances[root].timeRemap);
   expect(sample).toBeCloseTo(original,5);expect(instanceLocalTime(after,schema,root,time)).toBeCloseTo(sample,8);
  }
  validateCompositionDocument(JSON.parse(JSON.stringify(after)),schema);
 }
});

it('cut and paste snapshots preserve exact subcurves with new key identities',()=>{
 const {doc,root}=fixture();let curved=editCompositionTimeRemap(doc,schema,{instanceId:root,remap:{keyframes:[{id:'a',time:0,value:0,easing:'sine-in-out'},{id:'b',time:4,value:4,easing:'linear'}]},expectedRevision:0});
 curved=retimeCompositionTime(curved,schema,{instanceId:root,operation:'add',time:2,expectedRevision:curved.revision});
 const keys=curved.instances[root].timeRemap!.keyframes;
 const snapshots:CopiedKeyframe[]=keys.map(key=>({instanceId:root,channel:'time-remap',offset:key.time,value:key.value,easing:key.easing,...(key.curveSlice?{curveSlice:structuredClone(key.curveSlice)}:{})}));
 const cut=editCompositionKeyframeSelection(curved,schema,{operation:'remove',keys:keys.map(key=>({instanceId:root,channel:'time-remap',keyframeId:key.id})),time:0,timeSpace:'local',expectedRevision:curved.revision});
 const pasted=editCompositionKeyframeSelection(cut,schema,{operation:'paste',keyframes:snapshots,time:0,timeSpace:'local',expectedRevision:cut.revision});
 expect(pasted.version).toBe(3);expect(pasted.instances[root].timeRemap!.keyframes.some(key=>keys.some(old=>old.id===key.id))).toBe(false);
 for(let time=0;time<=4;time+=.125)expect(evaluateTimeRemap(time,pasted.instances[root].timeRemap)).toBe(evaluateTimeRemap(time,curved.instances[root].timeRemap));
 const listed=listCompositionKeyframes(pasted,schema).find(key=>key.channel==='time-remap'&&key.localTime===0)!;expect(listed.curveSlice).toEqual(keys[0].curveSlice);
 const flattened=editCompositionKeyframeSelection(pasted,schema,{operation:'easing',keys:[listed],easing:'linear',expectedRevision:pasted.revision});expect(flattened.instances[root].timeRemap!.keyframes[0].curveSlice).toBeUndefined();expect(flattened.version).toBe(3);
});

it('keeps independent clips in place and ordinary clipped keys projected and editable',()=>{
 const {doc,id,sibling}=fixture();doc.instances[id].timing={start:1,duration:1};
 const mapped=editCompositionTimeRemap(doc,schema,{instanceId:id,remap:{keyframes:[{id:'a',time:0,value:0,easing:'linear'},{id:'b',time:4,value:4,easing:'linear'}]},expectedRevision:0});
 const key=listCompositionKeyframes(mapped,schema).find(key=>key.instanceId===id&&key.channel!=='time-remap')!;expect(key.time).toBe(3);
 const moved=editCompositionKeyframe(mapped,schema,{instanceId:id,parameter:'x',keyframeId:key.keyframeId,time:3.5,expectedRevision:mapped.revision});expect(moved.instances[id].tracks.x.keyframes[0].time).toBe(2.5);
 const slowed=retimeCompositionTime(moved,schema,{instanceId:id,operation:'speed',percent:50,expectedRevision:moved.revision});
 expect(slowed.instances[sibling]).toEqual(doc.instances[sibling]);expect(slowed.settings).toEqual(doc.settings);expect(slowed.instances[id].tracks).toEqual(moved.instances[id].tracks);expect(slowed.instances[id].timing.duration).toBe(2);
});

it('initializing a trimmed clip preserves its identity clock across the whole project',()=>{
 const {doc,id}=fixture();doc.instances[id].timing={start:1,duration:1};
 const added=retimeCompositionTime(doc,schema,{instanceId:id,operation:'add',time:1.5,expectedRevision:0});
 for(let time=0;time<=4;time+=.25)expect(instanceLocalTime(added,schema,id,time)).toBe(instanceLocalTime(doc,schema,id,time));
 const key=listCompositionKeyframes(added,schema).find(key=>key.instanceId===id&&key.channel!=='time-remap')!;expect(key.time).toBe(3);
 expect(compositionRetimeModel(added,schema,id).points.map(point=>point.inputTime)).toEqual([0,.5,1]);
});

it('preserves offsets and uses each selected project occurrence through a folded parent',()=>{
 const {doc,root,id}=fixture();doc.instances[id].timing={start:0,duration:4,offset:3};
 const parent=editCompositionTimeRemap(doc,schema,{instanceId:root,remap:{keyframes:[{time:0,value:0},{time:2,value:4},{time:4,value:0}]},expectedRevision:0});
 const added=retimeCompositionTime(parent,schema,{instanceId:id,operation:'add',time:3,expectedRevision:parent.revision});
 const middle=compositionRetimeModel(added,schema,id).points.find(point=>!point.boundary)!;expect(middle.inputTime).toBe(5);expect(middle.occurrences.map(hit=>hit.start)).toEqual([1,3]);
 const moved=retimeCompositionTime(added,schema,{instanceId:id,operation:'move',keyframeId:middle.keyId!,time:3.5,expectedRevision:added.revision});expect(moved.instances[id].timeRemap!.keyframes[1].time).toBe(4);expect(moved.instances[root]).toEqual(parent.instances[root]);
 const hits=projectTimeIntervals(moved,schema,id,4,4,true,true);expect(hits.map(hit=>hit.start)).toEqual([.5,3.5]);
});

it('rejects an invalid later operation without exposing an ensured curve',()=>{
 const {doc,root}=fixture(),before=structuredClone(doc);
 expect(()=>applyCompositionBatch(doc,schema,{expectedRevision:0,operations:[{type:'time-remap/retime',instanceId:root,operation:'add',time:2},{type:'time-remap/retime',instanceId:root,operation:'speed',percent:0}]})).toThrow(/nonzero/);expect(doc).toEqual(before);
});
