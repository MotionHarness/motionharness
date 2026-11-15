import {expect,it} from 'vitest';import {defineComponent,defineComposition,discoverComposition,field,geometryValue,type GeometryValue,type InstanceReference} from '@motionharness/sdk';
import {createCompositionDocument,evaluateInstanceValues,setCompositionKeyframe} from '../src/composition/document.js';import {editCompositionGeometry} from '../src/composition/geometry.js';
const base=geometryValue({x:100,y:50,width:80,height:40});const Component=defineComponent({id:'box',parameters:{box:field.geometry({label:'Box',default:base,animatable:true,defaultAnimation:{keyframes:[{time:0,value:base},{time:1,value:{...base,x:200}}]}})},component:()=>null});const schema=discoverComposition(defineComposition({id:'geometry',component:Component,width:400,height:200,fps:30,duration:2}));
it('converts base and all keys atomically with stable key identities and supports animated resize',()=>{
 const document=createCompositionDocument(schema),id=document.rootInstanceId,keys=document.instances[id].tracks.box.keyframes.map(key=>key.id);
 let next=editCompositionGeometry(document,schema,{instanceId:id,parameter:'box',operation:'unit',unit:'composition-percent',expectedRevision:0});expect(next.revision).toBe(1);expect(next.instances[id].tracks.box.keyframes.map(key=>key.id)).toEqual(keys);expect((evaluateInstanceValues(next.instances[id],schema,.5).box as GeometryValue).x).toBe(37.5);
 next=editCompositionGeometry(next,schema,{instanceId:id,parameter:'box',operation:'aspect-lock',enabled:true,expectedRevision:1});next=editCompositionGeometry(next,schema,{instanceId:id,parameter:'box',operation:'resize',width:40,time:.5,expectedRevision:2});const value=evaluateInstanceValues(next.instances[id],schema,.5).box as GeometryValue;expect(value.width).toBe(40);expect(value.height).toBe(40);expect(value.aspectLocked).toBe(true);
 expect(()=>setCompositionKeyframe(next,schema,{instanceId:id,parameter:'box',time:.7,value:base,expectedRevision:3})).toThrow(/units/);expect(document.revision).toBe(0);
});
it('initial instance overrides convert declared animation into their unit at initialization',()=>{
 const root=defineComponent({id:'root',parameters:{child:field.component({label:'Child',component:Component,initialProps:{box:geometryValue({unit:'composition-percent',aspectLocked:true})}})},component:()=>null});const nested=discoverComposition(defineComposition({id:'nested',component:root,width:400,height:200,fps:30,duration:2})),document=createCompositionDocument(nested),id=(document.instances[document.rootInstanceId].values.child as InstanceReference).$instance;
 const value=evaluateInstanceValues(document.instances[id],nested,.5).box as GeometryValue;expect(value.x).toBe(37.5);expect(value.unit).toBe('composition-percent');expect(value.aspectLocked).toBe(true);
});
it('accepts CLI anchor coordinates in pixels while geometry position uses percent',()=>{
 const initial=createCompositionDocument(schema),id=initial.rootInstanceId;
 const percent=editCompositionGeometry(initial,schema,{instanceId:id,parameter:'box',operation:'unit',unit:'composition-percent',expectedRevision:0});
 const next=editCompositionGeometry(percent,schema,{instanceId:id,parameter:'box',operation:'anchor',anchor:{x:40,y:20},time:.5,expectedRevision:1});
 const value=evaluateInstanceValues(next.instances[id],schema,.5).box as GeometryValue;
 expect(value.anchorX).toBe(40);expect(value.anchorY).toBe(20);expect(value.unit).toBe('composition-percent');
 expect(value.x).toBe(37.5);expect(value.y).toBe(25);
});

it('WASM edits and animates geometry across zero without changing scale signs or key identities',()=>{
 let document=createCompositionDocument(schema);const id=document.rootInstanceId;
 document=setCompositionKeyframe(document,schema,{instanceId:id,parameter:'box',time:0,value:{...base,scaleX:-1,scaleY:0},expectedRevision:0});
 document=setCompositionKeyframe(document,schema,{instanceId:id,parameter:'box',time:1,value:{...base,scaleX:1,scaleY:0},expectedRevision:1});
 const keys=document.instances[id].tracks.box.keyframes.map(key=>key.id);
 expect(evaluateInstanceValues(document.instances[id],schema,.5).box).toMatchObject({scaleX:0,scaleY:0});
 const converted=editCompositionGeometry(document,schema,{instanceId:id,parameter:'box',operation:'unit',unit:'composition-percent',expectedRevision:2});
 expect(converted.instances[id].tracks.box.keyframes.map(key=>key.id)).toEqual(keys);
 expect(evaluateInstanceValues(converted.instances[id],schema,.5).box).toMatchObject({scaleX:0,scaleY:0});
});
