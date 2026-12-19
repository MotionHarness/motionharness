import {expect,it} from 'vitest';
import {defineComponent,defineComposition,discoverComposition,field} from '@motionharness/sdk';
import {createCompositionDocument,editCompositionTimeRemap} from '@motionharness/core/composition';
import {applyCompositionBatch} from '@motionharness/core/composition-commands';
import {editCompositionKeyframeSelection} from '@motionharness/core/composition-keyframes';
import {createKeyframeClipboard} from '../src/studio/keyframe-clipboard.js';
import {studioKeyframes} from '../src/studio/keyframe-index.js';

const schema=discoverComposition(defineComposition({id:'clipboard',width:100,height:100,fps:30,duration:8,component:defineComponent({id:'scene',component:()=>null,parameters:{
 x:field.number({label:'X',default:0,animatable:true,defaultAnimation:{keyframes:[{time:1,value:10,easing:'ease-in'},{time:2,value:20}],loop:{start:0,end:3,mode:'repeat'}}}),
 y:field.number({label:'Y',default:0,animatable:true,defaultAnimation:{keyframes:[{time:1,value:40}]}}),
}})}));
const reference=(document:ReturnType<typeof createCompositionDocument>,parameter:'x'|'y',index=0)=>({instanceId:document.rootInstanceId,parameter,keyframeId:document.instances[document.rootInstanceId].tracks[parameter].keyframes[index].id});

it('copies immutable values, easing and loop metadata and survives deletion of the original tracks',()=>{
 const clipboard=createKeyframeClipboard();let document=createCompositionDocument(schema);
 clipboard.copy(document,schema,[reference(document,'x'),reference(document,'x'),reference(document,'y')]);
 const copied=clipboard.read()!;expect(copied.keyframes).toHaveLength(2);expect(copied.keyframes.find(key=>key.parameter==='x')).toMatchObject({offset:0,value:10,easing:'ease-in',loop:{start:0,end:3,mode:'repeat'}});
 const removed=editCompositionKeyframeSelection(document,schema,{operation:'remove',keys:[reference(document,'x'),reference(document,'x',1),reference(document,'y')],time:0,expectedRevision:document.revision});
 expect(removed.instances[removed.rootInstanceId].tracks.x).toBeUndefined();expect(removed.instances[removed.rootInstanceId].tracks.y).toBeUndefined();
 expect(clipboard.canPaste(removed,schema)).toBe(true);
 const operation=clipboard.pasteOperations(removed,schema,4)[0];expect(operation).toMatchObject({type:'keyframes/selection',operation:'paste',time:4,timeSpace:'project',keyframes:copied.keyframes});
 const pasted=applyCompositionBatch(removed,schema,{expectedRevision:removed.revision,operations:[operation]});
 const tracks=pasted.instances[pasted.rootInstanceId].tracks;
 expect(tracks.x.keyframes[0]).toMatchObject({time:4,value:10,easing:'ease-in'});expect(tracks.y.keyframes[0]).toMatchObject({time:4,value:40});
 expect(tracks.x.loop).toEqual({start:0,end:3,mode:'repeat'});
 expect(tracks.x.keyframes[0].id).not.toBe(document.instances[document.rootInstanceId].tracks.x.keyframes[0].id);
 (document.instances[document.rootInstanceId].tracks.x.keyframes[0] as {value:number}).value=999;
 expect(clipboard.read()!.keyframes.find(key=>key.parameter==='x')!.value).toBe(10);
});

it('copies one source key from repeated projections and preserves the first chosen occurrence spacing',()=>{
 const clipboard=createKeyframeClipboard();let document=createCompositionDocument(schema);
 document=editCompositionTimeRemap(document,schema,{instanceId:document.rootInstanceId,remap:{keyframes:[{time:0,value:0},{time:4,value:4},{time:8,value:0}]},expectedRevision:document.revision});
 const keys=studioKeyframes(document,schema).filter(key=>key.parameter==='x');
 const one=keys.filter(key=>key.localTime===1),two=keys.filter(key=>key.localTime===2);
 clipboard.copy(document,schema,[one[1],one[0],two[1]]);
 expect(clipboard.read()!.keyframes).toHaveLength(2);
 expect(clipboard.read()!.keyframes.find(key=>key.value===20)!.offset).toBe(0);
 expect(clipboard.read()!.keyframes.find(key=>key.value===10)!.offset).toBe(1);
});

it('keeps local clipboard clocks separate and notifies menus on copy and clear',()=>{
 const clipboard=createKeyframeClipboard(),document=createCompositionDocument(schema),local={instanceId:document.rootInstanceId,input:false};
 let updates=0;const unsubscribe=clipboard.subscribe(()=>updates++);
 clipboard.copy(document,schema,[reference(document,'x'),reference(document,'x',1)],local);
 expect(clipboard.read()!.keyframes.map(key=>key.offset)).toEqual([0,1]);
 expect(clipboard.canPaste(document,schema,local)).toBe(true);expect(clipboard.canPaste(document,schema)).toBe(false);
 expect(clipboard.canPaste(document,schema,{...local,input:true})).toBe(false);
 expect(clipboard.canPaste(createCompositionDocument(schema),schema,local)).toBe(false);
 expect(()=>clipboard.copy(document,schema,[reference(document,'x')],{...local,input:true})).toThrow(/同一对象/);
 expect(clipboard.pasteOperations(document,schema,-2,local)[0]).toMatchObject({time:-2,timeSpace:'local'});
 clipboard.clear();expect(updates).toBe(2);expect(clipboard.canPaste(document,schema,local)).toBe(false);unsubscribe();
});

it('restores a cut remap before placing copied parameter keys in the resulting clock',()=>{
 const clipboard=createKeyframeClipboard();let document=createCompositionDocument(schema);
 document=editCompositionTimeRemap(document,schema,{instanceId:document.rootInstanceId,remap:{keyframes:[{time:0,value:0},{time:8,value:16}]},expectedRevision:document.revision});
 const listed=studioKeyframes(document,schema),keys=[...listed.filter(key=>key.parameter==='x'),...listed.filter(key=>key.channel==='time-remap')];
 clipboard.copy(document,schema,keys);
 const removed=editCompositionKeyframeSelection(document,schema,{operation:'remove',keys,time:0,expectedRevision:document.revision});
 expect(removed.instances[removed.rootInstanceId].timeRemap).toBeUndefined();
 const pasted=applyCompositionBatch(removed,schema,{expectedRevision:removed.revision,operations:clipboard.pasteOperations(removed,schema,0)});
 const instance=pasted.instances[pasted.rootInstanceId];
 expect(instance.timeRemap!.keyframes.map(key=>[key.time,key.value])).toEqual([[0,0],[8,16]]);
 expect(instance.tracks.x.keyframes.map(key=>[key.time,key.value])).toEqual([[1,10],[2,20]]);
});

it('leaves the saved document and clipboard unchanged when paste collides',()=>{
 const clipboard=createKeyframeClipboard(),document=createCompositionDocument(schema);
 clipboard.copy(document,schema,[reference(document,'x')]);const before=structuredClone(document),snapshot=structuredClone(clipboard.read());
 expect(()=>applyCompositionBatch(document,schema,{expectedRevision:document.revision,operations:clipboard.pasteOperations(document,schema,2)})).toThrow(/collide/);
 expect(document).toEqual(before);expect(clipboard.read()).toEqual(snapshot);
});

it('copies the incoming interval of a final key and rejects project overflow without clamping',()=>{
 const clipboard=createKeyframeClipboard(),document=createCompositionDocument(schema);
 clipboard.copy(document,schema,[reference(document,'x'),reference(document,'x',1)]);
 expect(()=>clipboard.pasteOperations(document,schema,7.5)).toThrow(/超出/);
 clipboard.copy(document,schema,[reference(document,'x',1)]);
 const operations=clipboard.pasteEasing(document,schema,[reference(document,'x',1)]);
 expect(operations).toEqual([{type:'keyframes/selection',operation:'easing',keys:[reference(document,'x')],easing:'ease-in'}]);
 expect(()=>clipboard.pasteEasing(document,schema,[reference(document,'x'),reference(document,'y')])).toThrow(/单条曲线/);
});

it('retargets one numeric track without carrying loop settings into an existing track',()=>{
 const clipboard=createKeyframeClipboard(),document=createCompositionDocument(schema);
 clipboard.copy(document,schema,[reference(document,'x'),reference(document,'x',1)]);
 const operations=clipboard.pasteOperations(document,schema,3,undefined,[reference(document,'y')]);
 const next=applyCompositionBatch(document,schema,{expectedRevision:0,operations});
 const tracks=next.instances[next.rootInstanceId].tracks;
 expect(tracks.x).toEqual(document.instances[document.rootInstanceId].tracks.x);
 expect(tracks.y.loop).toBeUndefined();
 expect(tracks.y.keyframes.map(k=>[k.time,k.value,k.easing])).toEqual([[1,40,'linear'],[3,10,'ease-in'],[4,20,'linear']]);
 expect(clipboard.read()!.keyframes[0].parameter).toBe('x');
 expect(()=>clipboard.pasteOperations(document,schema,3,undefined,[reference(document,'x'),reference(document,'y')])).toThrow(/目标曲线/);
 const other=structuredClone(schema);
 const fields=other.components[document.instances[document.rootInstanceId].componentId].parameters;
 Object.assign(fields.x,{basicProperty:'x'});Object.assign(fields.y,{basicProperty:'opacity'});
 expect(()=>clipboard.pasteOperations(document,other,3,undefined,[reference(document,'y')])).toThrow(/单位不同/);
});

it('rejects seconds into decibels and refuses a collision in a different target track atomically',()=>{
 const clipboard=createKeyframeClipboard(),document=createCompositionDocument(schema);
 clipboard.copy(document,schema,[reference(document,'x')]);
 const y=reference(document,'y'),original=structuredClone(document);
 const operations=clipboard.pasteOperations(document,schema,1,undefined,[y]);
 expect(()=>applyCompositionBatch(document,schema,{expectedRevision:0,operations})).toThrow(/collide/);
 expect(document).toEqual(original);
 const other=structuredClone(schema);
 Object.assign(other.components[document.instances[document.rootInstanceId].componentId],{audio:{volume:'y',startFrom:'x'}});
 expect(()=>clipboard.pasteOperations(document,other,4,undefined,[y])).toThrow(/单位不同/);
});
