import {expect,it} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {defineComponent,defineComposition,discoverComposition,field,type InstanceReference} from '@motionharness/sdk';
import {createCompositionDocument,editCompositionElements,editCompositionAudio,editCompositionParameter,editCompositionLayerOrder,setCompositionKeyframe,evaluateInstanceValues,validateCompositionDocument,compositionInstanceOwners,compositionTimeRanges,editCompositionVisibility,editCompositionTimeRemap} from '../src/composition/document.js';
import {applyCompositionBatch} from '../src/composition/batch.js';
import {compositionAssetReferences} from '../src/composition/assets.js';
import {CompositionView} from '../src/composition/runtime.js';

function fixture(){
  const Group=defineComponent({id:'group',parameters:{},component:()=>null});
  const Root=defineComponent({id:'root',parameters:{group:field.component({label:'Card',component:Group})},component:()=>createElement('div',null,'Original content')});
  const composition=defineComposition({id:'canvas-text',component:Root,width:640,height:360,fps:30,duration:5});
  const schema=discoverComposition(composition),document=createCompositionDocument(schema);
  return {composition,schema,document,group:(document.instances[document.rootInstanceId].values.group as InstanceReference).$instance};
}
it('adds text to an unprepared project, renders only in its window and saves ordinary editable data',()=>{
  const f=fixture(),before=structuredClone(f.document);
  const document=editCompositionElements(f.document,f.schema,{operation:'add',start:1,duration:2,initialProps:{text:'自由文本\nSecond line'},expectedRevision:0});
  const id=document.instances[document.rootInstanceId].elements![0].$instance;
  expect(f.document).toEqual(before);expect(document.version).toBe(4);
  expect(compositionInstanceOwners(document,f.schema).get(id)).toBe(document.rootInstanceId);
  expect(compositionTimeRanges(document,f.schema).get(id)).toMatchObject({start:1,end:3,editable:true});
  const saved=JSON.parse(JSON.stringify(document));validateCompositionDocument(saved,f.schema);
  const render=(time:number)=>renderToStaticMarkup(createElement(CompositionView,{...f,document:saved,time}));
  expect(render(.5)).not.toContain('自由文本');expect(render(2)).toContain('自由文本\nSecond line');expect(render(3)).not.toContain('自由文本');
  expect(render(2)).toContain('white-space:pre-wrap');expect(render(2)).toContain('Original content');
  const hidden=editCompositionVisibility(document,f.schema,{instanceId:document.rootInstanceId,visible:false,expectedRevision:document.revision});
  expect(renderToStaticMarkup(createElement(CompositionView,{...f,document:hidden,time:2}))).not.toContain('自由文本');
});

it('shares keyed edits, duplicate identities and atomic deletion with native sounds',()=>{
  const f=fixture();let document=editCompositionElements(f.document,f.schema,{operation:'add',start:1,expectedRevision:0});
  const id=document.instances[document.rootInstanceId].elements![0].$instance;
  for(const [time,value] of [[1,20],[2,100]])document=setCompositionKeyframe(document,f.schema,{instanceId:id,parameter:'x',time,value,expectedRevision:document.revision});
  expect(evaluateInstanceValues(document.instances[id],f.schema,.5).x).toBe(60);
  document=editCompositionAudio(document,f.schema,{operation:'add',ownerId:id,asset:{$asset:'a'.repeat(64),kind:'audio',name:'voice.wav'},expectedRevision:document.revision});
  document=editCompositionElements(document,f.schema,{operation:'duplicate',instanceId:id,expectedRevision:document.revision});
  const copy=document.instances[document.rootInstanceId].elements![1].$instance;
  expect(document.instances[copy].tracks.x.keyframes[0].id).not.toBe(document.instances[id].tracks.x.keyframes[0].id);
  expect(document.instances[copy].sounds![0].$instance).not.toBe(document.instances[id].sounds![0].$instance);
  const removed=applyCompositionBatch(document,f.schema,{expectedRevision:document.revision,operations:[{type:'instances/delete',instanceIds:[id]}]});
  expect(removed.instances[id]).toBeUndefined();expect(removed.instances[copy]).toBeDefined();expect(removed.timeMarkers??{}).toEqual({});
});

it('rejects nested text and invalid ordering without applying any part of a transaction',()=>{
  const f=fixture();let document=editCompositionElements(f.document,f.schema,{operation:'add',expectedRevision:0});
  const id=document.instances[document.rootInstanceId].elements![0].$instance,before=structuredClone(document);
  expect(()=>applyCompositionBatch(document,f.schema,{expectedRevision:document.revision,operations:[{type:'edit',instanceId:id,parameter:'text',value:'Should roll back'},{type:'elements',operation:'add',ownerId:f.group}]})).toThrow(/画布顶层/);
  expect(document).toEqual(before);
  expect(()=>editCompositionLayerOrder(document,f.schema,{instanceId:id,targetId:f.group,expectedRevision:document.revision})).toThrow(/自由文本/);
  const corrupt=structuredClone(document);corrupt.instances[f.group].elements=corrupt.instances[corrupt.rootInstanceId].elements;delete corrupt.instances[corrupt.rootInstanceId].elements;
  expect(()=>validateCompositionDocument(corrupt,f.schema)).toThrow(/画布顶层/);
});

it('places duplicated text above existing text after explicit layer ordering',()=>{
  const f=fixture();let document=editCompositionElements(f.document,f.schema,{operation:'add',expectedRevision:0});
  const first=document.instances[document.rootInstanceId].elements![0].$instance;
  document=editCompositionElements(document,f.schema,{operation:'add',expectedRevision:document.revision});
  const second=document.instances[document.rootInstanceId].elements![1].$instance;
  document=editCompositionLayerOrder(document,f.schema,{instanceId:first,targetId:second,expectedRevision:document.revision});
  document=editCompositionElements(document,f.schema,{operation:'duplicate',instanceId:first,expectedRevision:document.revision});
  const copy=document.instances[document.rootInstanceId].elements!.at(-1)!.$instance;
  expect(document.layerOrder![0]).toBe(copy);
  expect(document.layerOrder!.indexOf(first)).toBeGreaterThan(0);
});

it('retains imported font originals and accepts null only for the optional default font',()=>{
  const f=fixture();let document=editCompositionElements(f.document,f.schema,{operation:'add',expectedRevision:0});
  const id=document.instances[document.rootInstanceId].elements![0].$instance;
  expect(compositionAssetReferences(document,f.schema)).toEqual([]);
  const font={$asset:'b'.repeat(64),kind:'font' as const,name:'Text font.woff2'};
  document=editCompositionParameter(document,f.schema,{instanceId:id,parameter:'font',value:font,expectedRevision:document.revision});
  expect(compositionAssetReferences(document,f.schema)).toEqual([font]);
  expect(()=>editCompositionParameter(document,f.schema,{instanceId:id,parameter:'font',value:{...font,kind:'image'},expectedRevision:document.revision})).toThrow(/asset/);
  document=editCompositionParameter(document,f.schema,{instanceId:id,parameter:'font',value:null,expectedRevision:document.revision});
  expect(compositionAssetReferences(document,f.schema)).toEqual([]);
  expect(()=>editCompositionParameter(document,f.schema,{instanceId:id,parameter:'text',value:null,expectedRevision:document.revision})).toThrow();
});

it('keeps the document version and inherited clock when editing root time mappings',()=>{
  const f=fixture();let document=editCompositionElements(f.document,f.schema,{operation:'add',start:2,duration:1,expectedRevision:0});
  const id=document.instances[document.rootInstanceId].elements![0].$instance;
  document=editCompositionTimeRemap(document,f.schema,{instanceId:document.rootInstanceId,remap:{keyframes:[{time:0,value:0},{time:5,value:10}]},expectedRevision:document.revision});
  expect(document.version).toBe(4);expect(compositionTimeRanges(document,f.schema).get(id)).toMatchObject({start:1,end:1.5});
  document=editCompositionElements(document,f.schema,{operation:'add',start:1.5,expectedRevision:document.revision});
  expect(document.instances[document.instances[document.rootInstanceId].elements![1].$instance].timing.start).toBe(3);
});
