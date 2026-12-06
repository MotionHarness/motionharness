import {expect,it} from 'vitest';
import {defineComponent,defineComposition,discoverComposition,field,type InstanceReference} from '@motionharness/sdk';
import {createCompositionDocument,editCompositionList} from '../src/composition/document.js';
function fixture(value=48){
 const Item=defineComponent({id:'item',parameters:{size:field.number({label:'Size',default:12,min:1})},component:()=>null});
 return discoverComposition(defineComposition({id:'presets',width:100,height:100,fps:30,duration:2,component:defineComponent({id:'root',parameters:{items:field.componentList({label:'Items',component:Item,presets:{large:{label:'Large',values:{size:value}}},initialItems:[{}]})},component:()=>null})}));
}
it('creates a preset instance without modifying existing values or source defaults',()=>{
 const schema=fixture(),before=createCompositionDocument(schema),ownerId=before.rootInstanceId;
 const next=editCompositionList(before,schema,{ownerId,parameter:'items',operation:'add',preset:'large',expectedRevision:0});
 const refs=next.instances[ownerId].values.items as InstanceReference[];
 expect(next.instances[refs[0].$instance]).toEqual(before.instances[refs[0].$instance]);expect(next.instances[refs[1].$instance].values.size).toBe(48);expect(schema.components.item.parameters.size.default).toBe(12);
 expect(next.revision).toBe(1);expect(fixture(64).components.root.parameters.items.presets?.large.values.size).toBe(64);expect(next.instances[refs[1].$instance].values.size).toBe(48);
});
it('rejects invalid preset values at discovery and unknown preset commands atomically',()=>{
 expect(()=>fixture(-1)).toThrow();const schema=fixture(),document=createCompositionDocument(schema),snapshot=structuredClone(document);
 for(const operation of ['add','remove'] as const)expect(()=>editCompositionList(document,schema,{ownerId:document.rootInstanceId,parameter:'items',operation,preset:'missing',expectedRevision:0})).toThrow(/preset/);
 expect(document).toEqual(snapshot);
});
it('normalizes default geometry animation to the preset unit and aspect policy during initialization',async()=>{
 const {geometryValue}=await import('@motionharness/sdk/geometry');
 const base=geometryValue({x:100,y:50,width:80,height:40});
 const Item=defineComponent({id:'box',parameters:{box:field.geometry({label:'Box',default:base,animatable:true,defaultAnimation:{keyframes:[{time:0,value:base},{time:1,value:{...base,x:200}}]}})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'units',width:400,height:200,fps:30,duration:2,component:defineComponent({id:'root',parameters:{items:field.componentList({label:'Items',component:Item,presets:{relative:{label:'Relative',values:{box:geometryValue({unit:'composition-percent',aspectLocked:true})}}}})},component:()=>null})}));
 const before=createCompositionDocument(schema),next=editCompositionList(before,schema,{ownerId:before.rootInstanceId,parameter:'items',operation:'add',preset:'relative',expectedRevision:0});
 const id=(next.instances[next.rootInstanceId].values.items as InstanceReference[])[0].$instance;
 expect(next.instances[id].tracks.box.keyframes.map(frame=>frame.value)).toEqual([expect.objectContaining({unit:'composition-percent',aspectLocked:true,x:25}),expect.objectContaining({unit:'composition-percent',aspectLocked:true,x:50})]);
});
it('creates selected media and its instance atomically and rejects incompatible asset kinds',()=>{
 const image={$asset:'a'.repeat(64),kind:'image' as const,name:'default.png'},chosen={$asset:'b'.repeat(64),kind:'image' as const,name:'chosen.svg'};
 const Item=defineComponent({id:'media',parameters:{asset:field.asset({label:'Image',default:image,accept:'image'})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'media-add',width:100,height:100,fps:30,duration:2,component:defineComponent({id:'root',parameters:{items:field.componentList({label:'Images',component:Item})},component:()=>null})}));
 const before=createCompositionDocument(schema),request={ownerId:before.rootInstanceId,parameter:'items',operation:'add' as const,expectedRevision:0};
 const next=editCompositionList(before,schema,{...request,initialProps:{asset:chosen}}),id=(next.instances[next.rootInstanceId].values.items as InstanceReference[])[0].$instance;
 expect(next.revision).toBe(1);expect(next.instances[id].values.asset).toEqual(chosen);expect(Object.keys(before.instances)).toHaveLength(1);
 for(const initialProps of [{asset:{...chosen,kind:'video'}},{missing:1},{items:[]}])expect(()=>editCompositionList(before,schema,{...request,initialProps})).toThrow();
 expect(Object.keys(before.instances)).toHaveLength(1);
});
