import {expect,it,vi} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {defineComponent,defineComposition,discoverComposition,field,type InstanceReference} from '@motionharness/sdk';
import {createCompositionDocument} from '../src/composition/document.js';
import {createComponentControl,normalizeComponentCommands} from '../src/composition/component-editor.js';
function fixture(bindings:('gap'|'other'|'rows')[]=['gap']){const Row=defineComponent({id:'row',parameters:{text:field.text({label:'Text',default:'row'})},component:()=>null});
 const Root=defineComponent({id:'root',parameters:{gap:field.number({label:'Gap',default:10,animatable:true}),other:field.number({label:'Other',default:20}),rows:field.componentList({label:'Rows',component:Row,editableTiming:true,initialItems:[{},{}]})},controls:{gap:{label:'Gap control',parameters:bindings,component:({values})=>createElement('button',null,values.gap)}},component:()=>null});
 const composition=defineComposition({id:'editor',component:Root,width:100,height:100,fps:30,duration:3}),schema=discoverComposition(composition),document=createCompositionDocument(schema);return {composition,schema,document,id:document.rootInstanceId};}
it('host editors honor the same bound parameter and descendant scope as commands',()=>{
 const {composition,schema,document,id}=fixture(),calls:string[]=[];
 const element=createComponentControl(composition,schema,document,{instanceId:id,control:'gap',time:0,expectedRevision:0,expectedBuildId:'build'},{
  commit:async()=>{},invoke:async()=>{},renderField:(ref,name)=>{calls.push(`${ref.$instance}:${name}`);return createElement('input',{'aria-label':name});},
 });
 const render=(element.props as any).renderField;
 expect(renderToStaticMarkup(render({$instance:id},'gap'))).toContain('aria-label="gap"');
 expect(()=>render({$instance:id},'other')).toThrow(/unbound/);
 const child=(document.instances[id].values.rows as InstanceReference[])[0];
 expect(()=>render(child,'text')).toThrow(/scope/);
 expect(calls).toHaveLength(1);
});

it('normalizes commands without deriving clocks while retaining scope and version checks',async()=>{
 const {schema,document,id}=fixture(),[child,sibling]=document.instances[id].values.rows as InstanceReference[];
 const request={instanceId:child.$instance,time:1.25,expectedRevision:document.revision};
 const clock=vi.spyOn(await import('../src/composition/document.js'),'instanceLocalTime');
 try{
  expect(normalizeComponentCommands(document,schema,request,[{type:'edit',parameter:'text',value:'Updated'}])).toEqual([
   {type:'edit',instanceId:child.$instance,parameter:'text',value:'Updated',time:1.25},
  ]);
  expect(()=>normalizeComponentCommands(document,schema,request,[{type:'edit',instanceId:sibling.$instance,parameter:'text',value:'Outside'}])).toThrow(/scope/);
  expect(()=>normalizeComponentCommands(document,schema,{...request,expectedRevision:request.expectedRevision+1},[])).toThrow(/version changed/);
  expect(()=>normalizeComponentCommands(document,schema,request,[{type:'edit',parameter:'text',value:'Unbound'}],[])).toThrow(/unbound/);
  expect(clock).not.toHaveBeenCalled();
 }finally{clock.mockRestore();}
});

it('checks each explicit key against control bindings without expanding the selection',()=>{
 const axis=()=>field.number({label:'Axis',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:1}]}});
 const root=defineComponent({id:'key-controls',parameters:{x:axis(),y:axis()},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'key-controls',component:root,width:100,height:100,fps:30,duration:3})),document=createCompositionDocument(schema),id=document.rootInstanceId;
 const [x,y]=['x','y'].map(parameter=>({instanceId:id,parameter,keyframeId:document.instances[id].tracks[parameter].keyframes[0].id}));
 const request={instanceId:id,time:.5,expectedRevision:document.revision},move={type:'keyframes/selection' as const,operation:'move' as const,keys:[x],delta:.25},before=structuredClone(document);
 expect(normalizeComponentCommands(document,schema,request,[move],['x'])).toEqual([{...move,time:.5}]);
 expect(normalizeComponentCommands(document,schema,request,[{...move,keys:[x,y]}],['x','y'])).toEqual([{...move,keys:[x,y],time:.5}]);
 expect(()=>normalizeComponentCommands(document,schema,request,[{...move,keys:[x,y]}],['x'])).toThrow(/unbound/);
 expect(()=>normalizeComponentCommands(document,schema,request,[{...move,groupIds:['old']} as never],['x'])).toThrow(/groupIds/);
 expect(()=>normalizeComponentCommands(document,schema,request,[{...move,keys:undefined} as never],['x'])).toThrow(/keys must be an array/);
 expect(document).toEqual(before);
});

it('shares local clocks across scoped reads without changing nested start/offset arithmetic',async()=>{
 const documentApi=await import('../src/composition/document.js'),{instanceLocalTime}=documentApi;
 const Leaf=defineComponent({id:'clock-leaf',parameters:{clock:field.number({label:'Clock',default:0})},computed:{clock:{parameter:'clock',evaluate:(_,{time})=>time}},component:()=>null});
 const Group=defineComponent({id:'clock-group',parameters:{child:field.component({label:'Child',component:Leaf,timing:{start:.2,offset:.3}})},controls:{clock:{label:'Clock',parameters:['child'],component:()=>null}},component:()=>null});
 const Root=defineComponent({id:'clock-root',parameters:{group:field.component({label:'Group',component:Group,timing:{start:.1,offset:-.4}}),outside:field.component({label:'Other',component:Leaf})},component:()=>null});
 const composition=defineComposition({id:'clocks',component:Root,width:100,height:100,fps:30,duration:3}),schema=discoverComposition(composition),document=createCompositionDocument(schema);
 const group=document.instances[document.rootInstanceId].values.group as InstanceReference;
 const child=document.instances[group.$instance].values.child as InstanceReference;
 const outside=document.instances[document.rootInstanceId].values.outside as InstanceReference;
 const clock=vi.spyOn(documentApi,'instanceLocalTime');
 try{for(const time of [0,.1,.2,.6,2.9]){
   clock.mockClear();
   const control=createComponentControl(composition,schema,document,{instanceId:group.$instance,control:'clock',time,expectedRevision:document.revision,expectedBuildId:'a'},{commit:async()=>{},invoke:async()=>{}});
   expect(control.props.time).toBe(instanceLocalTime(document,schema,group.$instance,time));
   expect(control.props.read(child).clock).toBe(instanceLocalTime(document,schema,child.$instance,time));
   expect(control.props.read(child)).toBe(control.props.read(child));
   expect(()=>control.props.read(outside)).toThrow(/scope/);
   expect(clock).toHaveBeenCalledTimes(1);
   expect(clock).toHaveBeenCalledWith(document,schema,group.$instance,time);
  }
 }finally{clock.mockRestore();}
});
it('native linked fields commit once in scope and keep presentation labels out of project data',async()=>{
 const {composition,schema,document,id}=fixture(['gap','other']);
 let change!:(value:any)=>Promise<void>;let targets:any;let shown:any;
 const commit=vi.fn(async()=>{});
 const element=createComponentControl(composition,schema,document,{instanceId:id,control:'gap',time:.5,expectedRevision:0,expectedBuildId:'build'},{commit,invoke:async()=>{},renderField:(_ref,_name,parameter,_value,_readonly,onChange,bound)=>{change=onChange;targets=bound;shown=parameter;return null;}});
 (element.props as any).renderField({$instance:id},'gap',{label:'Together',linked:[{reference:{$instance:id},parameter:'other'},{reference:{$instance:id},parameter:'gap'}]});
 expect(shown.label).toBe('Together');expect(schema.components.root.parameters.gap.label).toBe('Gap');
 expect(targets).toEqual([{instanceId:id,parameter:'gap'},{instanceId:id,parameter:'other'}]);
 await change(32);expect(commit).toHaveBeenCalledOnce();
 expect(commit.mock.calls[0]).toEqual([expect.objectContaining({expectedRevision:0,expectedBuildId:'build'}),[
  expect.objectContaining({type:'edit',instanceId:id,parameter:'gap',value:32,time:.5}),
  expect.objectContaining({type:'edit',instanceId:id,parameter:'other',value:32,time:.5}),
 ]]);
});
it('checks every linked field before rendering a native editor',()=>{
 const {composition,schema,document,id}=fixture();
 const renderField=vi.fn();
 const element=createComponentControl(composition,schema,document,{instanceId:id,control:'gap',time:0,expectedRevision:0,expectedBuildId:'b'},{commit:async()=>{},invoke:async()=>{},renderField});
 expect(()=>(element.props as any).renderField({$instance:id},'gap',{linked:[{reference:{$instance:id},parameter:'other'}]})).toThrow(/unbound/);
 expect(renderField).not.toHaveBeenCalled();
});

it('PRO navigation resolves scoped destinations without edits or document mutation',async()=>{
 const {composition,schema,document,id}=fixture(['rows']);
 const before=JSON.stringify(document),openPro=vi.fn(async()=>{}),commit=vi.fn(async()=>{}),invoke=vi.fn(async()=>{});
 const element=createComponentControl(composition,schema,document,{instanceId:id,control:'gap',time:0,expectedRevision:0,expectedBuildId:'b'},{commit,invoke,openPro});
 const child=(document.instances[id].values.rows as InstanceReference[])[0];
 await (element.props as any).openPro(child,'text');
 expect(openPro).toHaveBeenCalledWith(expect.objectContaining({expectedBuildId:'b'}),{instanceId:child.$instance,parameter:'text'});
 await expect((element.props as any).openPro({$instance:id},'other')).rejects.toThrow(/unbound/);
 await expect((element.props as any).openPro(child,'missing')).rejects.toThrow(/Unknown field/);
 expect(commit).not.toHaveBeenCalled();expect(invoke).not.toHaveBeenCalled();expect(JSON.stringify(document)).toBe(before);
});
