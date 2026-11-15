import { expect, it } from 'vitest';
import { defineComponent, defineComposition, discoverComposition, field } from '@motionharness/sdk';
import { createCompositionDocument } from '../src/composition/document.js';
import { applyCompositionBatch } from '../src/composition/batch.js';
const schema=discoverComposition(defineComposition({id:'batch',width:100,height:100,fps:30,duration:2,component:defineComponent({id:'range',parameters:{lower:field.number({label:'Lower',default:1,animatable:true}),upper:field.number({label:'Upper',default:10})},component:()=>null})}));
it('builds one immutable candidate and advances the revision once across mixed operations',()=>{
 const document=createCompositionDocument(schema),id=document.rootInstanceId;
 const result=applyCompositionBatch(document,schema,{expectedRevision:0,operations:[{type:'edit',instanceId:id,parameter:'lower',value:20},{type:'edit',instanceId:id,parameter:'upper',value:30},{type:'keyframe/set',instanceId:id,parameter:'lower',time:0,value:20},{type:'settings',settings:{fps:60}}]});
 expect(result.revision).toBe(1);expect(result.instances[id].values).toEqual({lower:20,upper:30});expect(result.instances[id].tracks.lower.keyframes[0].value).toBe(20);expect(result.settings.fps).toBe(60);
 expect(document.revision).toBe(0);expect(document.instances[id].values.lower).toBe(1);expect(document.instances[id].tracks).toEqual({});
});
it('rejects late failures, stale revisions and invalid batches without mutating the input',()=>{
 const document=createCompositionDocument(schema),id=document.rootInstanceId,before=structuredClone(document);
 expect(()=>applyCompositionBatch(document,schema,{expectedRevision:0,operations:[{type:'edit',instanceId:id,parameter:'lower',value:5},{type:'edit',instanceId:id,parameter:'upper',value:'bad'}]})).toThrow(/operation 2/);
 expect(()=>applyCompositionBatch(document,schema,{expectedRevision:1,operations:[{type:'edit',instanceId:id,parameter:'lower',value:5}]})).toThrow(/changed/);
 for(const operations of [[],[{type:'constructor'}],[{type:'edit',instanceId:id,parameter:'lower',value:5,expectedRevision:0}]])expect(()=>applyCompositionBatch(document,schema,{expectedRevision:0,operations:operations as any})).toThrow();
 expect(document).toEqual(before);
});
