import {expect,it} from 'vitest';
import {defineComponent,defineComposition,discoverComposition,field,type EffectInstance,type TransformValue} from '@motionharness/sdk';
import {createCompositionDocument,editCompositionAudio,editCompositionKeyframe,editCompositionTimeRemap} from '../src/composition/document.js';
import {editCompositionKeyframeSelection,listCompositionKeyframes,type CopiedKeyframe} from '../src/composition/keyframe-selection.js';
import {applyCompositionBatch} from '../src/composition/batch.js';
import {normalizeComponentCommands} from '../src/composition/component-editor.js';

const transform:TransformValue={x:0,y:0,scaleX:1,scaleY:1,rotation:0};
const Child=defineComponent({id:'paste-child',parameters:{x:field.number({label:'X',default:0,animatable:true})},component:()=>null});
const Root=defineComponent({id:'paste-root',parameters:{
 x:field.number({label:'X',default:0,animatable:true}),pose:field.transform({label:'Pose',default:transform,animatable:true}),
 text:field.text({label:'Text',default:'Static'}),fx:field.effects({label:'Effects',initial:[{type:'blur'}]}),
 child:field.component({label:'Child',component:Child,timing:{start:.5}}),outside:field.component({label:'Outside',component:Child}),
},controls:{child:{label:'Child',parameters:['child'],component:()=>null}},component:()=>null});
const schema=discoverComposition(defineComposition({id:'paste',component:Root,width:100,height:100,duration:4,fps:30}));
const fixture=()=>{const document=createCompositionDocument(schema,undefined,{x:0}),id=document.rootInstanceId;return {document,id,child:(document.instances[id].values.child as {$instance:string}).$instance,outside:(document.instances[id].values.outside as {$instance:string}).$instance};};
const paste=(document:ReturnType<typeof createCompositionDocument>,keyframes:readonly CopiedKeyframe[],time:number,timeSpace:'project'|'local'='project')=>editCompositionKeyframeSelection(document,schema,{operation:'paste',keyframes,time,timeSpace,expectedRevision:document.revision});

it('restores cut number, transform and effect snapshots with new identities, curves and loops',()=>{
 const {document,id}=fixture(),effect=(document.instances[id].values.fx as EffectInstance<'blur'>[])[0];
 document.instances[id].tracks.x={keyframes:[{id:'number',time:1,value:13,easing:'ease-in'}],loop:{start:0,end:2,mode:'repeat'}};
 document.instances[id].tracks.pose={keyframes:[{id:'transform',time:1,value:{...transform,x:25},easing:'ease-out'}]};
 effect.tracks={radius:{keyframes:[{id:'effect',time:1,value:7,easing:'step-end'}]}};
 const keys=listCompositionKeyframes(document,schema).filter(key=>key.instanceId===id);
 const snapshots:CopiedKeyframe[]=structuredClone(keys.map(key=>({instanceId:id,parameter:key.parameter!,...(key.effectId?{effectId:key.effectId,name:key.name}:{}),offset:0,value:key.value,easing:key.easing,...(key.loop?{loop:key.loop}:{})})));
 const before=structuredClone(snapshots),cut=editCompositionKeyframeSelection(document,schema,{operation:'remove',keys,time:0,expectedRevision:0});
 expect(cut.instances[id].tracks.x).toBeUndefined();expect((cut.instances[id].values.fx as EffectInstance<'blur'>[])[0].tracks!.radius).toBeUndefined();
 const restored=paste(cut,snapshots,2),listed=listCompositionKeyframes(restored,schema).filter(key=>key.instanceId===id);
 expect(listed.map(key=>key.value)).toEqual(keys.map(key=>key.value));expect(listed.map(key=>key.easing)).toEqual(keys.map(key=>key.easing));
 expect(listed.every(key=>key.localTime===2&&!keys.some(old=>old.keyframeId===key.keyframeId))).toBe(true);
 expect(restored.instances[id].tracks.x.loop).toEqual(document.instances[id].tracks.x.loop);expect(snapshots).toEqual(before);
});

it('uses copied values after source edits and preserves an existing destination loop',()=>{
 const {document,id}=fixture();document.instances[id].tracks.x={keyframes:[{id:'source',time:1,value:12,easing:'ease-in'}],loop:{start:0,end:3,mode:'ping-pong'}};
 const snapshot:CopiedKeyframe={instanceId:id,parameter:'x',offset:0,value:12,easing:'ease-in',loop:{start:0,end:2,mode:'repeat'}};
 const changed=editCompositionKeyframe(document,schema,{instanceId:id,parameter:'x',keyframeId:'source',value:99,expectedRevision:0});
 const result=paste(changed,[snapshot],2);
 expect(result.instances[id].tracks.x.keyframes.map(key=>key.value)).toEqual([99,12]);expect(result.instances[id].tracks.x.loop).toEqual(document.instances[id].tracks.x.loop);
});

it('pastes native curves before descendants and locates regular keys with the final clocks',()=>{
 const {document,id,child}=fixture();
 const snapshots:CopiedKeyframe[]=[
  {instanceId:child,parameter:'x',offset:1,value:31,easing:'linear'},
  {instanceId:child,channel:'time-remap',offset:.5,value:0,easing:'linear'},
  {instanceId:child,channel:'time-remap',offset:1.5,value:2,easing:'linear'},
  {instanceId:id,channel:'time-remap',offset:0,value:0,easing:'linear'},
  {instanceId:id,channel:'time-remap',offset:2,value:4,easing:'linear'},
 ];
 const result=paste(document,snapshots,0);
 expect(result.instances[id].timeRemap!.keyframes.map(key=>key.time)).toEqual([0,2]);
 expect(result.instances[child].timeRemap!.keyframes.map(key=>key.time)).toEqual([.5,2.5]);
 expect(result.instances[child].tracks.x.keyframes[0]).toMatchObject({time:1,value:31});
 expect(result.version).toBe(2);expect(document.instances[id].timeRemap).toBeUndefined();
});

it('shares project boundary clamping, permits negative local time, and rejects collisions atomically',()=>{
 const {document,id}=fixture(),snapshot:CopiedKeyframe={instanceId:id,parameter:'x',offset:0,value:1,easing:'linear'};
 const result=paste(document,[snapshot,{...snapshot,offset:1,value:2}],3.8);
 expect(result.instances[id].tracks.x.keyframes.map(key=>key.time)).toEqual([3,4]);
 expect(paste(document,[snapshot],-2,'local').instances[id].tracks.x.keyframes[0].time).toBe(-2);
 const before=structuredClone(result);expect(()=>paste(result,[snapshot],3)).toThrow(/collide/);expect(result).toEqual(before);
 expect(()=>paste(document,[snapshot,{...snapshot,value:2}],1)).toThrow(/collide/);
 expect(()=>applyCompositionBatch(document,schema,{expectedRevision:0,operations:[{type:'rename',title:'Not saved'},{type:'keyframes/selection',operation:'paste',time:1,keyframes:[snapshot,{...snapshot,value:2}]}]})).toThrow();
 expect(document.title).toBeUndefined();
 for(const bad of [{...snapshot,offset:-1},{...snapshot,easing:undefined},{...snapshot,parameter:'text'},{...snapshot,instanceId:'missing'}])expect(()=>paste(document,[bad as CopiedKeyframe],1)).toThrow();
});

it('keeps local paste in one clock and retains component control destination restrictions',()=>{
 const {document,id,child,outside}=fixture(),snapshot:CopiedKeyframe={instanceId:child,parameter:'x',offset:0,value:1,easing:'linear'};
 const request={instanceId:id,time:0,expectedRevision:0};
 expect(normalizeComponentCommands(document,schema,request,[{type:'keyframes/selection',operation:'paste',keyframes:[snapshot],time:1}],['child'])).toHaveLength(1);
 expect(()=>normalizeComponentCommands(document,schema,request,[{type:'keyframes/selection',operation:'paste',keyframes:[{...snapshot,instanceId:outside}],time:1}],['child'])).toThrow(/scope/);
 expect(()=>normalizeComponentCommands(document,schema,request,[{type:'keyframes/selection',operation:'paste',keyframes:[{instanceId:id,channel:'time-remap',offset:0,value:0,easing:'linear'}],time:1}],['child'])).toThrow(/own instance timing/);
 expect(()=>paste(document,[snapshot,{...snapshot,instanceId:outside}],1,'local')).toThrow(/one instance/);
 const mapped=editCompositionTimeRemap(document,schema,{instanceId:id,expectedRevision:0,remap:{keyframes:[{time:0,value:0},{time:2,value:2},{time:4,value:0}]}});
 expect(paste(mapped,[snapshot],3).instances[child].tracks.x.keyframes[0].time).toBe(.5);
});

it('keeps linked video source keys read-only while allowing volume and pan snapshots',async()=>{
 const {defineMediaComponent}=await import('@motionharness/sdk');
 const Video=defineMediaComponent({id:'paste-video',asset:{$asset:'b'.repeat(64),kind:'video',name:'video.mp4'}});
 const Scene=defineComponent({id:'paste-video-root',parameters:{video:field.component({label:'Video',component:Video})},component:()=>null});
 const contract=discoverComposition(defineComposition({id:'linked-paste',component:Scene,width:100,height:100,duration:3,fps:30}));
 let document=createCompositionDocument(contract);const video=(document.instances[document.rootInstanceId].values.video as {$instance:string}).$instance;
 document=editCompositionAudio(document,contract,{operation:'link-video',instanceId:video,expectedRevision:document.revision});const id=document.instances[video].sounds![0].$instance;
 const place=(keyframes:readonly CopiedKeyframe[])=>editCompositionKeyframeSelection(document,contract,{operation:'paste',keyframes,time:1,expectedRevision:document.revision});
 for(const parameter of ['startFrom','playbackRate','loop','hold','holdAt'])expect(()=>place([{instanceId:id,parameter,offset:0,value:['loop','hold'].includes(parameter)?true:1,easing:'linear'}])).toThrow(/linked video/);
 const next=place([{instanceId:id,parameter:'volumeDb',offset:0,value:-6,easing:'linear'},{instanceId:id,parameter:'pan',offset:0,value:.4,easing:'linear'}]);
 expect(next.instances[id].tracks.volumeDb.keyframes[0].value).toBe(-6);expect(next.instances[id].tracks.pan.keyframes[0].value).toBe(.4);
 expect(()=>place([{instanceId:id,channel:'time-remap',offset:0,value:0,easing:'linear'}])).toThrow(/video clock/);
 expect(document.instances[id].tracks).toEqual({});
});

it('rejects computed outputs and reactivates keyframes on an explicitly baked static driver',()=>{
 const {document,id}=fixture(),contract=structuredClone(schema);
 contract.components[document.instances[id].componentId].outputs={calculated:{parameter:'x'}};
 const snapshot:CopiedKeyframe={instanceId:id,parameter:'x',offset:0,value:23,easing:'ease-out'};
 const write=(doc:typeof document)=>editCompositionKeyframeSelection(doc,contract,{operation:'paste',keyframes:[snapshot],time:2,expectedRevision:doc.revision});
 expect(()=>write(document)).toThrow(/Computed output is read-only/);
 const baked=structuredClone(document);baked.instances[id].drivers={x:'static'};
 const pasted=write(baked);expect(pasted.instances[id].drivers!.x).toBe('keyframes');expect(pasted.instances[id].tracks.x.keyframes[0].value).toBe(23);
 expect(baked.instances[id].drivers!.x).toBe('static');expect(baked.instances[id].tracks.x).toBeUndefined();
});
