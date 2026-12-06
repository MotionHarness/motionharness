import {expect,it} from 'vitest';
import {defineComponent,defineComposition,discoverComposition,field,type InstanceReference} from '@motionharness/sdk';
import {createCompositionDocument} from '@motionharness/core/composition';
import {applyCompositionBatch} from '@motionharness/core/composition-commands';
import {duplicateSelectedInstances} from '../src/studio/duplicate-selection.js';
it('checks the combined list capacity before duplicating selected objects',()=>{
 const Item=defineComponent({id:'item',parameters:{},component:()=>null}),Root=defineComponent({id:'root',parameters:{items:field.componentList({label:'Items',component:Item,initialItems:[{},{}],maxItems:3})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'duplicate',component:Root,width:100,height:100,fps:30,duration:1})),document=createCompositionDocument(schema),ids=(document.instances[document.rootInstanceId].values.items as InstanceReference[]).map(ref=>ref.$instance);
 expect(()=>duplicateSelectedInstances(document,schema,ids)).toThrow(/上限/);
 const next=applyCompositionBatch(document,schema,{operations:duplicateSelectedInstances(document,schema,[ids[0]]),expectedRevision:0});
 expect(next.instances[next.rootInstanceId].values.items).toHaveLength(3);
 expect(()=>duplicateSelectedInstances(document,schema,[document.rootInstanceId])).toThrow(/列表项/);
});
it('duplicates and removes only the selected ancestor, including its sounds',async()=>{
 const {editCompositionAudio}=await import('@motionharness/core/composition');
 const {deleteSelectedInstances}=await import('../src/studio/delete-selection.js');
 const Item=defineComponent({id:'group',parameters:{},component:()=>null});
 const Root=defineComponent({id:'root',parameters:{items:field.componentList({label:'Items',component:Item,initialItems:[{}]})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'nested-selection',component:Root,width:100,height:100,fps:30,duration:1}));
 let document=createCompositionDocument(schema);const id=(document.instances[document.rootInstanceId].values.items as InstanceReference[])[0].$instance;
 document=editCompositionAudio(document,schema,{operation:'add',ownerId:id,asset:{$asset:'a'.repeat(64),kind:'audio',name:'voice.wav'},expectedRevision:0});
 const sound=document.instances[id].sounds![0].$instance;
 for(const operation of [duplicateSelectedInstances,deleteSelectedInstances]){
  const operations=operation(document,schema,[id,sound]);expect(operations).toHaveLength(1);
  const soundOnly=applyCompositionBatch(document,schema,{operations:operation(document,schema,[sound]),expectedRevision:document.revision});
  expect(soundOnly.instances[id].sounds??[]).toHaveLength(operation===duplicateSelectedInstances?2:0);
  const next=applyCompositionBatch(document,schema,{operations,expectedRevision:document.revision});
  expect(next.revision).toBe(document.revision+1);
  if(operation===deleteSelectedInstances){expect(next.instances[id]).toBeUndefined();expect(next.instances[sound]).toBeUndefined();}
  else expect(next.instances[next.rootInstanceId].values.items).toHaveLength(2);
 }
});
