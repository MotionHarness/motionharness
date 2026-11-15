import {expect,it} from 'vitest';
import {defineComponent,defineComposition,discoverComposition,field,type TableRow} from '@motionharness/sdk';
import {createCompositionDocument,editCompositionParameter} from '../src/composition/document.js';
import {editCompositionMarkers,listCompositionMarkers} from '../src/composition/markers.js';
import {importCompositionTable} from '../src/composition/table.js';
import {compositionAssetUsages} from '../src/composition/asset-library.js';

it('a table-cell target keeps its stable row ID through reordering and exposes original and current values',()=>{
 const root=defineComponent({id:'root',parameters:{data:field.table({label:'Data',identity:'key',columns:{key:field.text({label:'Key',default:''}),value:field.number({label:'Value',default:0})},initialRows:[{key:'a',value:10},{key:'b',value:20}]})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'table-markers',component:root,width:100,height:100,fps:30,duration:3}));
 let document=createCompositionDocument(schema);const instanceId=document.rootInstanceId,rowId=(document.instances[instanceId].values.data as TableRow[])[0].id;
 document=editCompositionMarkers(document,schema,{operation:'upsert',expectedRevision:document.revision,markers:[{id:'cell',timeSpace:'object',label:'Cell',target:{kind:'parameter',instanceId,parameter:'data',rowId,column:'value'}}]});
 expect(listCompositionMarkers(document,schema)[0].context?.value).toBe(10);
 document=importCompositionTable(document,schema,{instanceId,parameter:'data',rows:[{key:'b',value:20},{key:'a',value:15}],expectedRevision:document.revision});
 const marker=listCompositionMarkers(document,schema)[0];expect(marker.targetInfo?.value).toBe(15);expect(marker.context?.value).toBe(10);expect(marker.target).toMatchObject({rowId});
 document=importCompositionTable(document,schema,{instanceId,parameter:'data',rows:[{key:'b',value:20}],expectedRevision:document.revision});
 expect(listCompositionMarkers(document,schema)[0].targetStatus).toBe('missing');
});

it('original asset references remain retained by the annotation after replacement',()=>{
 const before={$asset:'a'.repeat(64),kind:'image' as const,name:'before.svg'},after={$asset:'b'.repeat(64),kind:'image' as const,name:'after.svg'};
 const root=defineComponent({id:'root',parameters:{image:field.asset({label:'Image',accept:'image',default:before})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'asset-markers',component:root,width:100,height:100,fps:30,duration:3}));
 let document=createCompositionDocument(schema),instanceId=document.rootInstanceId;
 document=editCompositionMarkers(document,schema,{operation:'upsert',expectedRevision:document.revision,markers:[{id:'asset',timeSpace:'object',label:'Image',target:{kind:'parameter',instanceId,parameter:'image'}}]});
 document=editCompositionParameter(document,schema,{instanceId,parameter:'image',value:after,expectedRevision:document.revision});
 expect(compositionAssetUsages(document,schema).some(usage=>usage.kind==='marker'&&usage.markerId==='asset'&&usage.reference.$asset===before.$asset)).toBe(true);
 expect(listCompositionMarkers(document,schema)[0].targetInfo?.value).toEqual(after);
});
