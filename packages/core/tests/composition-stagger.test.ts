import { expect, it } from 'vitest';
import { defineComponent, defineComposition, discoverComposition, field, type InstanceReference } from '@motionharness/sdk';
import { createCompositionDocument, instanceLocalTime } from '../src/composition/document.js';
import { staggerCompositionInstances } from '../src/composition/stagger.js';
import { applyCompositionBatch } from '../src/composition/batch.js';
function fixture(editableTiming=true){
 const Item=defineComponent({id:'item',parameters:{x:field.number({label:'X',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:10}]}})},component:()=>null});
 const List=defineComponent({id:'list',parameters:{items:field.componentList({label:'Items',component:Item,editableTiming,timing:{start:3,duration:2},initialItems:[{},{},{}]})},component:()=>null});
 const Root=defineComponent({id:'root',parameters:{list:field.component({label:'List',component:List,timing:{start:2}})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'stagger',component:Root,width:100,height:100,fps:30,duration:10}));
 const document=createCompositionDocument(schema),owner=(document.instances[document.rootInstanceId].values.list as InstanceReference).$instance;
 const ids=(document.instances[owner].values.items as InstanceReference[]).map(ref=>ref.$instance);
 return {schema,document,ids};
}
it('stagger is one immutable edit preserving IDs, durations and local keyframes under nested timing',()=>{
 const {schema,document,ids}=fixture(),before=structuredClone(document);
 const next=staggerCompositionInstances(document,schema,{instanceIds:ids,start:.5,step:.25,expectedRevision:0});
 expect(next.revision).toBe(1);
 ids.forEach((id,i)=>{expect(next.instances[id].timing).toEqual({start:.5+i*.25,duration:2});expect(next.instances[id].tracks).toEqual(document.instances[id].tracks);expect(instanceLocalTime(next,schema,id,3)).toBe(.5-i*.25);});
 expect(document).toEqual(before);
 const reversed=applyCompositionBatch(next,schema,{expectedRevision:1,operations:[{type:'stagger',instanceIds:[...ids].reverse(),start:1,step:-.5},{type:'settings',settings:{fps:60}}]});
 expect(reversed.revision).toBe(2);expect(ids.map(id=>reversed.instances[id].timing.start)).toEqual([0,.5,1]);
});
it('stagger rejects stale, duplicate, uneditable and overflowing requests atomically',()=>{
 const {schema,document,ids}=fixture(),before=structuredClone(document),request={instanceIds:ids,start:0,step:.2,expectedRevision:0};
 for(const input of [{expectedRevision:1},{instanceIds:[]},{instanceIds:[ids[0],ids[0]]},{instanceIds:[ids[0],'constructor']},{step:NaN},{start:Number.MAX_VALUE,step:Number.MAX_VALUE}])expect(()=>staggerCompositionInstances(document,schema,{...request,...input})).toThrow();
 const locked=fixture(false);expect(()=>staggerCompositionInstances(locked.document,locked.schema,{...request,instanceIds:locked.ids})).toThrow(/not editable/);
 expect(document).toEqual(before);
});
