import { expect, it } from 'vitest';
import { defineComponent, defineComposition, discoverComposition, field, type InstanceReference, type TableRow } from '@motionharness/sdk';
import { createCompositionDocument } from '../src/composition/document.js';
import { importCompositionTable, parseDelimitedTable } from '../src/composition/table.js';
const columns={key:field.text({label:'Key',default:''}),value:field.number({label:'Value',default:0,min:0}),label:field.text({label:'Label',default:''})};
function fixture(){
 const Row=defineComponent({id:'row',parameters:{...columns,progress:field.number({label:'Progress',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:1}]}})},component:()=>null});
 const Root=defineComponent({id:'root',parameters:{data:field.table({label:'Data',columns,identity:'key',initialRows:[{key:'a',value:10,label:'A'},{key:'b',value:20,label:'B'}]}),items:field.componentList({label:'Items',component:Row,initialItems:[{key:'a',value:10},{key:'b',value:20}]})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'table',component:Root,width:100,height:100,fps:30,duration:3}));const document=createCompositionDocument(schema);return {schema,document,id:document.rootInstanceId};
}
it('parses quoted CSV/TSV, BOM, CRLF, embedded newlines, empty and escaped cells strictly',()=>{
 expect(parseDelimitedTable('\uFEFFa,b\r\n"first,\nsecond","quote""here"\r\n')).toEqual([['a','b'],['first,\nsecond','quote"here']]);
 expect(parseDelimitedTable('a\tb\n1\t\n','\t')).toEqual([['a','b'],['1','']]);
 for(const input of ['a"b','"a"x','"unterminated'])expect(()=>parseDelimitedTable(input)).toThrow();
});
it('replaces plain rows by identity without creating instances, preserves omitted cells and allocates new row identities',()=>{
 const {schema,document,id}=fixture(),old=document.instances[id].values.data as TableRow[];
 const next=importCompositionTable(document,schema,{instanceId:id,parameter:'data',text:'key,value\nb,22\nc,30',expectedRevision:0});
 const rows=next.instances[id].values.data as TableRow[];
 expect(rows[0]).toEqual({id:old[1].id,values:{key:'b',value:22,label:'B'}});expect(rows[1].id).not.toBe(old[0].id);expect(rows[1].values.label).toBe('');
 expect(Object.keys(next.instances)).toEqual(Object.keys(document.instances));expect(next.revision).toBe(1);expect((document.instances[id].values.data as TableRow[])[1].values.value).toBe(20);
});
it('reconciles component rows while preserving existing keys and dropping only removed subtrees',()=>{
 const {schema,document,id}=fixture(),refs=document.instances[id].values.items as InstanceReference[],old=document.instances[refs[1].$instance];
 const next=importCompositionTable(document,schema,{instanceId:id,parameter:'items',identity:'key',rows:[{key:'b',value:25},{key:'c',value:30}],expectedRevision:0});
 const updated=next.instances[id].values.items as InstanceReference[];
 expect(updated[0]).toEqual(refs[1]);expect(next.instances[refs[1].$instance].tracks).toEqual(old.tracks);expect(next.instances[refs[0].$instance]).toBeUndefined();expect(next.instances[updated[1].$instance].tracks.progress.keyframes).toHaveLength(2);
 expect(()=>importCompositionTable(next,schema,{instanceId:id,parameter:'items',identity:'key',rows:[{key:'b',progress:1}],expectedRevision:1})).toThrow(/animated column/);
});
it('rejects duplicate identities, invalid cells, mappings, bounds and stale writes without mutation',()=>{
 const {schema,document,id}=fixture(),before=structuredClone(document),request={instanceId:id,parameter:'data',expectedRevision:0};
 for(const extra of [{rows:[{key:'a'},{key:'a'}]},{rows:[{key:'c',value:-1}]},{rows:[{value:1}]},{text:'key,value\na,'},{text:'key,key\na,b'},{text:'key,value\na,1,2'},{rows:[],text:''},{rows:[],expectedRevision:1},{rows:[{key:'a'}],columns:{key:'value',other:'value'}},{rows:[JSON.parse('{"__proto__":"bad"}')] }])expect(()=>importCompositionTable(document,schema,{...request,...extra})).toThrow();
 expect(document).toEqual(before);
 const next=importCompositionTable(document,schema,{...request,text:'ID\tAmount\nb\t25',delimiter:'\t',columns:{ID:'key',Amount:'value'}});expect((next.instances[id].values.data as TableRow[])[0].values.value).toBe(25);
});

it('rejects animated table columns and duplicate initial identities during discovery',()=>{
 const declaration=(parameter:any)=>defineComposition({id:'bad',width:1,height:1,fps:1,duration:1,component:defineComponent({id:'root',parameters:{table:parameter},component:()=>null})});
 expect(()=>discoverComposition(declaration(field.table({label:'Bad',identity:'key',columns,initialRows:[{key:'a',value:1,label:'A'},{key:'a',value:2,label:'B'}]})))).toThrow(/duplicate table identity/);
 expect(()=>discoverComposition(declaration(field.table({label:'Bad',identity:'key',columns:{key:field.text({label:'Key',default:'a',animatable:true})}})))).toThrow(/static scalar/);
});
