import {expect,it} from 'vitest';
import {defineComponent,defineComposition,discoverComposition,field,type InstanceReference} from '@motionharness/sdk';
import {createCompositionDocument} from '@motionharness/core/composition';
import {applyCompositionBatch} from '@motionharness/core/composition-commands';
import {deleteSelectedInstances} from '../src/studio/delete-selection.js';
it('removes legal list items and defers minimum-count items in one operation',()=>{
 const Row=defineComponent({id:'row',parameters:{},component:()=>null});const Root=defineComponent({id:'root',parameters:{rows:field.componentList({label:'Rows',component:Row,initialItems:[{},{},{}],minItems:1})},component:()=>null});const schema=discoverComposition(defineComposition({id:'delete',component:Root,width:100,height:100,fps:30,duration:1}));const document=createCompositionDocument(schema),refs=document.instances[document.rootInstanceId].values.rows as InstanceReference[];
 const all=applyCompositionBatch(document,schema,{operations:deleteSelectedInstances(document,schema,refs.map(ref=>ref.$instance)),expectedRevision:0});
 expect(all.instances[all.rootInstanceId].values.rows).toEqual([refs[2]]);expect(all.instances[refs[2].$instance].visible).toBe(false);
 expect(Object.values(all.timeMarkers??{})).toHaveLength(1);
 expect(deleteSelectedInstances(all,schema,[refs[2].$instance])).toEqual([]);
 const operations=deleteSelectedInstances(document,schema,refs.slice(0,2).map(ref=>ref.$instance));const next=applyCompositionBatch(document,schema,{operations,expectedRevision:0});expect(next.revision).toBe(1);expect(next.instances[next.rootInstanceId].values.rows).toEqual([refs[2]]);expect(document.instances[document.rootInstanceId].values.rows).toHaveLength(3);
 expect(()=>deleteSelectedInstances(document,schema,[document.rootInstanceId])).toThrow(/不能删除/);
});
