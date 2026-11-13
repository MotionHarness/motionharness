import {expect,it} from 'vitest';
import {basicTransformParameters,defineComponent,defineComposition,discoverComposition,basicTransformValue,applyTransformOffset,changeBasicAnchor} from '@motionharness/sdk';
import {createCompositionDocument} from '@motionharness/core/composition';
import {applyCompositionBatch} from '@motionharness/core/composition-commands';
import {basicBindings,basicTransformEdits,evaluatedBasicTransform} from '../src/studio/basic-transform.js';
it('canvas edits only changed scalar channels and preserve unrelated curves',()=>{
 const schema=discoverComposition(defineComposition({id:'basic',width:800,height:450,duration:3,fps:30,component:defineComponent({id:'root',parameters:basicTransformParameters({animations:{y:{keyframes:[{time:0,value:30},{time:1,value:0}]},opacity:{keyframes:[{time:0,value:0},{time:.5,value:1}]}}}),component:()=>null})}));
 const document=createCompositionDocument(schema),id=document.rootInstanceId,origin=evaluatedBasicTransform(document,schema,id,.3),operations=basicTransformEdits(id,basicBindings(document,schema,id)!,origin,{...origin,y:12},.3);
 expect(operations).toEqual([{type:'edit',instanceId:id,parameter:'y',value:12,time:.3}]);
 const edited=applyCompositionBatch(document,schema,{operations,expectedRevision:document.revision});expect(edited.instances[id].tracks.opacity).toEqual(document.instances[id].tracks.opacity);expect(edited.instances[id].tracks.y.keyframes).toHaveLength(3);expect(edited.instances[id].tracks.rotation).toBeUndefined();
});
it('canvas rotation writes the base angle while numeric rotation continues to mean the base angle',async()=>{
 const {basicParameterEdits}=await import('../src/studio/basic-transform.js');
 const schema=discoverComposition(defineComposition({id:'offset',width:200,height:100,duration:2,fps:30,component:defineComponent({id:'root',parameters:basicTransformParameters({animations:{rotation:{keyframes:[{time:0,value:10},{time:2,value:10}]},x:{keyframes:[{time:0,value:0},{time:2,value:50}]}}}),component:()=>null})}));
 const document=createCompositionDocument(schema),id=document.rootInstanceId,bindings=basicBindings(document,schema,id)!;
 const offset={x:5,y:-2,rotation:3},shown=applyTransformOffset(evaluatedBasicTransform(document,schema,id,1),offset);
 const operations=basicTransformEdits(id,bindings,shown,{...shown,rotation:20},1,offset);
 expect(operations).toEqual([{type:'edit',instanceId:id,parameter:'rotation',value:17,time:1}]);
 const saved=applyCompositionBatch(document,schema,{expectedRevision:0,operations});
 expect(applyTransformOffset(evaluatedBasicTransform(saved,schema,id,1),offset).rotation).toBe(20);
 expect(saved.instances[id].tracks.rotation.keyframes).toHaveLength(3);
 expect(saved.instances[id].tracks.x).toEqual(document.instances[id].tracks.x);
 const numeric=applyCompositionBatch(document,schema,{expectedRevision:0,operations:basicParameterEdits(document,schema,id,'rotation',20,1)});
 expect(applyTransformOffset(evaluatedBasicTransform(numeric,schema,id,1),offset).rotation).toBe(23);
 expect(basicTransformEdits(id,bindings,shown,{...shown,x:shown.x+8},1,offset)).toEqual([{type:'edit',instanceId:id,parameter:'x',value:33,time:1}]);
 const anchor=changeBasicAnchor(shown,{x:4,y:7}),anchorOps=basicTransformEdits(id,bindings,shown,anchor,1,offset);
 const anchored=applyCompositionBatch(document,schema,{expectedRevision:0,operations:anchorOps});
 const result=applyTransformOffset(evaluatedBasicTransform(anchored,schema,id,1),offset);
 expect(result.x).toBeCloseTo(anchor.x,10);expect(result.y).toBeCloseTo(anchor.y,10);
 expect(result.anchorX).toBe(4);expect(result.anchorY).toBe(7);
 expect(anchorOps.some(op=>op.type==='edit'&&op.parameter==='rotation')).toBe(false);
});
it('keeps size and scale distinct, and links explicit width/height only when aspect lock is enabled',async()=>{
 const {basicSizeParameters}=await import('@motionharness/sdk'),{basicSizeEdits}=await import('../src/studio/basic-transform.js');
 const schema=discoverComposition(defineComposition({id:'size',width:800,height:450,duration:3,fps:30,component:defineComponent({id:'root',parameters:{...basicTransformParameters(),...basicSizeParameters(200,100)},component:()=>null})}));
 const doc=createCompositionDocument(schema),id=doc.rootInstanceId;doc.instances[id].values.aspectLocked=true;
 const ops=basicSizeEdits(doc,schema,id,'width',300,0),next=applyCompositionBatch(doc,schema,{operations:ops,expectedRevision:doc.revision});
 expect(next.instances[id].values).toMatchObject({width:300,height:150,scaleX:1,scaleY:1});
 const {resolveParameterDraft,parameterContextKey}=await import('../src/studio/parameter-draft.js');
 const preview=resolveParameterDraft(doc,schema,'b',0,{instanceId:id,parameter:'width',value:300,contextKey:parameterContextKey(doc,schema,'b',0,id,'width')});expect(preview?.instances[id].values).toMatchObject({width:300,height:150});
 expect(basicSizeEdits(doc,schema,id,'scaleX',2,0)).toEqual([{type:'edit',instanceId:id,parameter:'scaleX',value:2,time:0}]);
});

it('skew has its own curve and incomplete bindings are rejected',()=>{
 const parameters=basicTransformParameters({animations:{skew:{keyframes:[{time:0,value:0},{time:1,value:30}]}}});
 const schema=discoverComposition(defineComposition({id:'skew',width:800,height:450,duration:3,fps:30,component:defineComponent({id:'root',parameters,component:()=>null})}));
 const doc=createCompositionDocument(schema),id=doc.rootInstanceId,origin=evaluatedBasicTransform(doc,schema,id,.5);
 expect(origin.skew).toBe(15);
 const ops=basicTransformEdits(id,basicBindings(doc,schema,id)!,origin,{...origin,skew:25},.5);
 expect(ops).toEqual([{type:'edit',instanceId:id,parameter:'skew',value:25,time:.5}]);
 const next=applyCompositionBatch(doc,schema,{operations:ops,expectedRevision:doc.revision});
 expect(next.instances[id].tracks.skew.keyframes).toHaveLength(3);
 expect(next.instances[id].values.rotation).toBe(0);
 delete schema.components.root.parameters.skew;
 expect(basicBindings(doc,schema,id)).toBeUndefined();
});

it('links scale at the evaluated ratio in one batch and invalidates a preview when its companion changes',async()=>{
 const {basicParameterEdits}=await import('../src/studio/basic-transform.js');
 const {resolveParameterDraft,parameterContextKey}=await import('../src/studio/parameter-draft.js');
 const schema=discoverComposition(defineComposition({id:'scale',width:800,height:450,duration:3,fps:30,component:defineComponent({id:'root',parameters:basicTransformParameters({animations:{scaleX:{keyframes:[{time:0,value:1},{time:1,value:3}]},scaleY:{keyframes:[{time:0,value:2},{time:1,value:6}]}}}),component:()=>null})}));
 const document=createCompositionDocument(schema),id=document.rootInstanceId;
 const operations=basicParameterEdits(document,schema,id,'scaleX',3,.5,true);
 expect(operations).toEqual([{type:'edit',instanceId:id,parameter:'scaleX',value:3,time:.5},{type:'edit',instanceId:id,parameter:'scaleY',value:6,time:.5}]);
 const draft={instanceId:id,parameter:'scaleX',value:3,scaleLinked:true,contextKey:parameterContextKey(document,schema,'b',.5,id,'scaleX')};
 const preview=resolveParameterDraft(document,schema,'b',.5,draft)!;
 const saved=applyCompositionBatch(document,schema,{operations,expectedRevision:document.revision});
 expect(evaluatedBasicTransform(preview,schema,id,.5)).toMatchObject({scaleX:3,scaleY:6});
 expect(saved.instances[id].tracks.scaleX.keyframes).toHaveLength(3);
 expect(saved.instances[id].tracks.scaleY.keyframes).toHaveLength(3);
 expect(saved.instances[id].tracks.scaleX.keyframes.filter(k=>k.time!==.5)).toEqual(document.instances[id].tracks.scaleX.keyframes);
 expect(basicParameterEdits(document,schema,id,'scaleX',3,.5,false)).toHaveLength(1);
 expect(basicParameterEdits(document,schema,id,'scaleY',8,.5,true)[1]).toMatchObject({parameter:'scaleX',value:4});
 document.instances[id].values.scaleY=4;
 expect(resolveParameterDraft(document,schema,'b',.5,draft)).toBeUndefined();
});

it('resets linked scale to both source defaults and default tracks, while unlocked reset preserves the other axis',async()=>{
 const {basicParameterResetTargets}=await import('../src/studio/basic-transform.js');
 const schema=discoverComposition(defineComposition({id:'reset-scale',width:800,height:450,duration:3,fps:30,component:defineComponent({id:'root',parameters:basicTransformParameters({animations:{scaleY:{keyframes:[{time:0,value:2},{time:1,value:4}]}}}),component:()=>null})}));
 const original=createCompositionDocument(schema),id=original.rootInstanceId;
 const changed=applyCompositionBatch(original,schema,{expectedRevision:original.revision,operations:[{type:'edit',instanceId:id,parameter:'scaleX',value:3,time:.5},{type:'edit',instanceId:id,parameter:'scaleY',value:6,time:.5},{type:'edit',instanceId:id,parameter:'rotation',value:20,time:.5}]});
 for(const parameter of ['scaleX','scaleY']){
  const linked=applyCompositionBatch(changed,schema,{expectedRevision:changed.revision,operations:[{type:'reset',parameters:basicParameterResetTargets(changed,schema,id,parameter,true)}]});
  expect(linked.revision).toBe(changed.revision+1);
  for(const axis of ['scaleX','scaleY']){
   expect(linked.instances[id].values[axis]).toEqual(original.instances[id].values[axis]);
   expect(linked.instances[id].tracks[axis]?.keyframes.map(({id:_,...key})=>key)).toEqual(original.instances[id].tracks[axis]?.keyframes.map(({id:_,...key})=>key));
  }
  expect(linked.instances[id].values.rotation).toBe(20);
  const unlocked=applyCompositionBatch(changed,schema,{expectedRevision:changed.revision,operations:[{type:'reset',parameters:basicParameterResetTargets(changed,schema,id,parameter,false)}]});
  const other=parameter==='scaleX'?'scaleY':'scaleX';
  expect(unlocked.instances[id].values[other]).toEqual(changed.instances[id].values[other]);
  expect(unlocked.instances[id].tracks[other]).toEqual(changed.instances[id].tracks[other]);
 }
});

it('zero scale has no invented linked ratio; independent edits and reset can recover it',async()=>{
 const {basicParameterEdits,basicParameterResetTargets}=await import('../src/studio/basic-transform.js');
 const schema=discoverComposition(defineComposition({id:'zero-scale',width:800,height:450,duration:3,fps:30,component:defineComponent({id:'root',parameters:basicTransformParameters({defaults:{scaleX:0,scaleY:-2}}),component:()=>null})}));
 const document=createCompositionDocument(schema),id=document.rootInstanceId;
 expect(()=>basicParameterEdits(document,schema,id,'scaleX',1,0,true)).toThrow(/Unlink.*reset/);
 const operations=basicParameterEdits(document,schema,id,'scaleX',1,0,false);
 expect(operations).toEqual([{type:'edit',instanceId:id,parameter:'scaleX',value:1,time:0}]);
 expect(basicParameterEdits(document,schema,id,'scaleX',0,0,true)).toHaveLength(1);
 expect(basicParameterResetTargets(document,schema,id,'scaleX',true)).toEqual([{instanceId:id,parameter:'scaleX'},{instanceId:id,parameter:'scaleY'}]);
 const edited=applyCompositionBatch(document,schema,{operations,expectedRevision:0});
 expect(evaluatedBasicTransform(edited,schema,id,0)).toMatchObject({scaleX:1,scaleY:-2});
});
