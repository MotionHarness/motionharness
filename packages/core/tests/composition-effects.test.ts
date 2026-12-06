import {expect,it} from 'vitest';import {defineComponent,defineComposition,discoverComposition,field,type EffectInstance} from '@motionharness/sdk';
import {createCompositionDocument,evaluateInstanceValues} from '../src/composition/document.js';import {editCompositionEffects} from '../src/composition/effects.js';import {applyCompositionBatch} from '../src/composition/batch.js';
const schema=discoverComposition(defineComposition({id:'effects',width:100,height:100,fps:30,duration:3,component:defineComponent({id:'root',parameters:{fx:field.effects({label:'Effects',initial:[{type:'blur'}]})},component:()=>null})}));
it('effect edits preserve identity, animate at local seconds and retain static value after final key removal',()=>{
 let document=createCompositionDocument(schema);const id=document.rootInstanceId,effectId=(document.instances[id].values.fx as EffectInstance<'blur'>[])[0].id;
 const edit=(extra:Record<string,unknown>)=>{document=editCompositionEffects(document,schema,{instanceId:id,parameter:'fx',effectId,expectedRevision:document.revision,...extra} as any);};
 edit({operation:'set',name:'radius',value:6});edit({operation:'keyframe-set',name:'radius',time:0,value:0});edit({operation:'keyframe-set',name:'radius',time:1,value:10});
 expect((evaluateInstanceValues(document.instances[id],schema,.5).fx as EffectInstance<'blur'>[])[0].params.radius).toBe(5);
 edit({operation:'loop',name:'radius',loop:{start:0,end:1,mode:'ping-pong'}});expect((evaluateInstanceValues(document.instances[id],schema,1.5).fx as EffectInstance<'blur'>[])[0].params.radius).toBe(5);
 edit({operation:'set',name:'radius',time:1.5,value:7});const stack=document.instances[id].values.fx as EffectInstance<'blur'>[];expect(stack[0].tracks!.radius!.keyframes.map(key=>key.time)).toEqual([0,.5,1]);
 for(const frame of [...stack[0].tracks!.radius!.keyframes])edit({operation:'keyframe-remove',name:'radius',keyframeId:frame.id,time:.5});expect((document.instances[id].values.fx as EffectInstance<'blur'>[])[0].params.radius).toBeTypeOf('number');expect((document.instances[id].values.fx as EffectInstance<'blur'>[])[0].tracks!.radius).toBeUndefined();
});
it('stack operations batch atomically and copies receive fresh identities and keys',()=>{
 const document=createCompositionDocument(schema),id=document.rootInstanceId,effectId=(document.instances[id].values.fx as EffectInstance<'blur'>[])[0].id;
 const keyed=editCompositionEffects(document,schema,{instanceId:id,parameter:'fx',effectId,operation:'keyframe-set',name:'intensity',time:0,value:.5,expectedRevision:0});
 const duplicated=editCompositionEffects(keyed,schema,{instanceId:id,parameter:'fx',effectId,operation:'duplicate',expectedRevision:1});const items=duplicated.instances[id].values.fx as EffectInstance<'blur'>[];expect(items[0].id).not.toBe(items[1].id);expect(items[0].tracks!.intensity!.keyframes[0].id).not.toBe(items[1].tracks!.intensity!.keyframes[0].id);
 const before=structuredClone(duplicated);expect(()=>applyCompositionBatch(duplicated,schema,{expectedRevision:2,operations:[{type:'effects',instanceId:id,parameter:'fx',effectId,operation:'set',name:'radius',value:20},{type:'effects',instanceId:id,parameter:'fx',effectId,operation:'set',name:'radius',value:-1}]})).toThrow();expect(duplicated).toEqual(before);
});
it('effect key value editing preserves identity/time and validates the value atomically',()=>{
 const document=createCompositionDocument(schema),id=document.rootInstanceId,effectId=(document.instances[id].values.fx as EffectInstance<'blur'>[])[0].id;
 const keyed=editCompositionEffects(document,schema,{instanceId:id,parameter:'fx',effectId,operation:'keyframe-set',name:'radius',time:1,value:10,expectedRevision:0});const key=(keyed.instances[id].values.fx as EffectInstance<'blur'>[])[0].tracks!.radius!.keyframes[0];
 const next=editCompositionEffects(keyed,schema,{instanceId:id,parameter:'fx',effectId,operation:'keyframe-edit',name:'radius',keyframeId:key.id,value:20,expectedRevision:1});expect((next.instances[id].values.fx as EffectInstance<'blur'>[])[0].tracks!.radius!.keyframes[0]).toEqual({...key,value:20});expect(()=>editCompositionEffects(keyed,schema,{instanceId:id,parameter:'fx',effectId,operation:'keyframe-edit',name:'radius',keyframeId:key.id,value:-1,expectedRevision:1})).toThrow();expect(key.value).toBe(10);
});

it('blend mode animates enabled discretely and rejects intensity writes and keys atomically',()=>{
 let document=createCompositionDocument(schema);const id=document.rootInstanceId;
 document=editCompositionEffects(document,schema,{instanceId:id,parameter:'fx',operation:'add',effect:{type:'blend-mode',params:{mode:'screen'}},expectedRevision:0});
 const blend=(document.instances[id].values.fx as EffectInstance[]).find(effect=>effect.type==='blend-mode')!;
 expect(blend).not.toHaveProperty('intensity');
 for(const operation of ['set','keyframe-set'] as const){
  const before=JSON.stringify(document);
  expect(()=>editCompositionEffects(document,schema,{instanceId:id,parameter:'fx',effectId:blend.id,operation,name:'intensity',time:0,value:0,expectedRevision:document.revision})).toThrow(/Unknown effect parameter/);
  expect(JSON.stringify(document)).toBe(before);
 }
 for(const [time,value] of [[0,false],[1,true]] as const)document=editCompositionEffects(document,schema,{instanceId:id,parameter:'fx',effectId:blend.id,operation:'keyframe-set',name:'enabled',time,value,expectedRevision:document.revision});
 for(const [time,enabled] of [[0,false],[.5,false],[1,true]] as const){
  const effect=(evaluateInstanceValues(document.instances[id],schema,time).fx as EffectInstance[]).find(effect=>effect.id===blend.id)!;
  expect(effect.enabled).toBe(enabled);expect(effect).not.toHaveProperty('intensity');
 }
});
