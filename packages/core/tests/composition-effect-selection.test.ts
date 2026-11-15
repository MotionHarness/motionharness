import {expect,it} from 'vitest';
import {defineComponent,defineComposition,discoverComposition,field,type EffectInstance} from '@motionharness/sdk';
import {createCompositionDocument,editCompositionList} from '../src/composition/document.js';
import {editCompositionEffects} from '../src/composition/effects.js';
import {editCompositionKeyframeSelection,listCompositionKeyframes,resolveCompositionKeyframeSelection} from '../src/composition/keyframe-selection.js';
const child=defineComponent({id:'child',parameters:{gain:field.number({label:'Gain',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:1}]}}),fx:field.effects({label:'Effects',initial:[{type:'blur'}]})},component:()=>null});
const schema=discoverComposition(defineComposition({id:'selections',width:100,height:100,fps:30,duration:3,component:child}));
function setup(){let doc=createCompositionDocument(schema);const id=doc.rootInstanceId,effectId=(doc.instances[id].values.fx as EffectInstance<'blur'>[])[0].id;for(const time of [0,1])doc=editCompositionEffects(doc,schema,{instanceId:id,parameter:'fx',effectId,operation:'keyframe-set',name:'radius',time,value:time*10,expectedRevision:doc.revision});return {doc,id,effectId};}
it('WASM scales effect and ordinary tracks together without changing their values or curves',()=>{
 const {doc}=setup();const keys=listCompositionKeyframes(doc,schema);
 const next=editCompositionKeyframeSelection(doc,schema,{operation:'scale',keys:[...keys].reverse(),anchor:0,factor:2,expectedRevision:doc.revision});
 const actual=listCompositionKeyframes(next,schema);
 for(const before of keys){const after=actual.find(key=>key.keyframeId===before.keyframeId)!;expect(after).toEqual({...before,time:before.time!*2,localTime:before.localTime*2});}
 expect(actual.some(key=>key.effectId)).toBe(true);
});
it('moves explicit ordinary and effect selections atomically and samples complete deletion',()=>{
 let {doc,id}=setup();const keys=listCompositionKeyframes(doc,schema).filter(key=>key.localTime===0);
 expect(resolveCompositionKeyframeSelection(doc,{keys:[keys[1]]},schema)).toHaveLength(1);
 doc=editCompositionKeyframeSelection(doc,schema,{operation:'move',keys,delta:.2,expectedRevision:doc.revision});
 expect(listCompositionKeyframes(doc,schema).filter(key=>keys.some(ref=>ref.keyframeId===key.keyframeId)).every(key=>key.time===.2)).toBe(true);
 const before=structuredClone(doc);expect(()=>editCompositionKeyframeSelection(doc,schema,{operation:'move',keys,delta:.8,expectedRevision:doc.revision})).toThrow(/collide/);expect(doc).toEqual(before);
 doc=editCompositionKeyframeSelection(doc,schema,{operation:'easing',keys,easing:{type:'cubic-bezier',x1:.3,y1:0,x2:.7,y2:1},expectedRevision:doc.revision});expect(listCompositionKeyframes(doc,schema).filter(key=>keys.some(ref=>ref.keyframeId===key.keyframeId)).every(key=>typeof key.easing==='object')).toBe(true);
 doc=editCompositionKeyframeSelection(doc,schema,{operation:'remove',keys:listCompositionKeyframes(doc,schema),time:.6,expectedRevision:doc.revision});expect(listCompositionKeyframes(doc,schema)).toEqual([]);expect(doc.instances[id].values.gain).toBeCloseTo(.5);expect((doc.instances[id].values.fx as EffectInstance<'blur'>[])[0].params.radius).toBeCloseTo(5);
});
it('duplicates effect and component keys with fresh identities and independent selection',()=>{
 const nested=discoverComposition(defineComposition({id:'nested',width:100,height:100,fps:30,duration:3,component:defineComponent({id:'list',parameters:{items:field.componentList({label:'Items',component:child,initialItems:[{}]})},component:()=>null})}));
 let doc=createCompositionDocument(nested);const id=(doc.instances[doc.rootInstanceId].values.items as {$instance:string}[])[0].$instance,effectId=(doc.instances[id].values.fx as EffectInstance<'blur'>[])[0].id;
 doc=editCompositionEffects(doc,nested,{instanceId:id,parameter:'fx',effectId,operation:'keyframe-set',name:'radius',time:0,value:5,expectedRevision:doc.revision});
 const original=listCompositionKeyframes(doc,nested);
 doc=editCompositionList(doc,nested,{ownerId:doc.rootInstanceId,parameter:'items',operation:'duplicate',instanceId:id,expectedRevision:doc.revision});
 const copies=listCompositionKeyframes(doc,nested).filter(key=>key.instanceId!==id);
 expect(copies).toHaveLength(original.length);expect(copies.every(key=>!original.some(old=>old.keyframeId===key.keyframeId))).toBe(true);
 const effectCopy=editCompositionEffects(doc,nested,{instanceId:id,parameter:'fx',effectId,operation:'duplicate',expectedRevision:doc.revision});
 const effectKeys=listCompositionKeyframes(effectCopy,nested).filter(key=>key.instanceId===id&&key.effectId);
 expect(effectKeys).toHaveLength(2);expect(new Set(effectKeys.map(key=>key.keyframeId)).size).toBe(2);
 const selected=resolveCompositionKeyframeSelection(effectCopy,{keys:[effectKeys[0]]},nested);expect(selected).toHaveLength(1);
});
