import {expect,it} from 'vitest';
import {defineComponent,defineComposition,discoverComposition,field,type InstanceReference,type TableRow} from '@motionharness/sdk';
import {createCompositionDocument,editCompositionParameter,editCompositionSettings,editCompositionTiming} from '../src/composition/document.js';
import {resetCompositionDefaults} from '../src/composition/reset.js';
function fixture(){
 const Child=defineComponent({id:'child',parameters:{text:field.text({label:'Text',default:'default'})},component:()=>null});
 const Root=defineComponent({id:'root',parameters:{text:field.text({label:'Text',default:'Title'}),value:field.number({label:'Value',default:3,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:1}],loop:{start:0,end:1,mode:'repeat'}}}),children:field.componentList({label:'Children',component:Child,editableTiming:true,timing:{start:.5,duration:2},initialItems:[{text:'Initial'}]}),data:field.table({label:'Data',identity:'code',columns:{code:field.text({label:'Code',default:''})},initialRows:[{code:'A'}]})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'reset',component:Root,width:100,height:100,fps:30,duration:3})),document=createCompositionDocument(schema),id=document.rootInstanceId;
 return {schema,document,id,child:(document.instances[id].values.children as InstanceReference[])[0].$instance};
}
it('resets selected current defaults, default animation, settings and timing in one revision',()=>{
 const {schema,document,id,child}=fixture();let edited=editCompositionParameter(document,schema,{instanceId:id,parameter:'value',value:.7,time:.5,expectedRevision:0});
 edited=editCompositionParameter(edited,schema,{instanceId:id,parameter:'text',value:'Keep me',expectedRevision:1});edited=editCompositionSettings(edited,schema,{settings:{width:200,fps:60},expectedRevision:2});edited=editCompositionTiming(edited,schema,{instanceId:child,timing:{start:1},expectedRevision:3});
 const result=resetCompositionDefaults(edited,schema,{parameters:[{instanceId:id,parameter:'value'}],settings:['width'],timings:[child],expectedRevision:4});
 expect(result.revision).toBe(5);expect(result.instances[id].values.text).toBe('Keep me');expect(result.settings).toEqual({...schema.settings,fps:60});expect(result.instances[child].timing).toEqual({start:.5,duration:2});
 const track=result.instances[id].tracks.value;expect(track.keyframes).toHaveLength(2);expect(track.loop?.mode).toBe('repeat');expect(track.keyframes[0].id).not.toBe(document.instances[id].tracks.value.keyframes[0].id);expect(edited.instances[id].tracks.value.keyframes).toHaveLength(3);
 const newer=structuredClone(schema);newer.components.root.parameters.text.default='New default';expect(edited.instances[id].values.text).toBe('Keep me');expect(resetCompositionDefaults(edited,newer,{parameters:[{instanceId:id,parameter:'text'}],expectedRevision:4}).instances[id].values.text).toBe('New default');
});
it('structural reset replaces subtrees and table identities while retaining other state',()=>{
 const {schema,document,id,child}=fixture(),before=structuredClone(document);
 const next=resetCompositionDefaults(document,schema,{parameters:[{instanceId:id,parameter:'children'},{instanceId:id,parameter:'data'}],expectedRevision:0});
 const newId=(next.instances[id].values.children as InstanceReference[])[0].$instance;
 expect(newId).not.toBe(child);expect(next.instances[child]).toBeUndefined();expect(next.instances[newId].values.text).toBe('Initial');
 expect((next.instances[id].values.data as TableRow[])[0].id).not.toBe((document.instances[id].values.data as TableRow[])[0].id);expect(document).toEqual(before);
});
it('rejects empty, unknown, stale, duplicate and overlapping resets atomically',()=>{
 const {schema,document,id,child}=fixture(),before=structuredClone(document),target={instanceId:id,parameter:'text'};
 for(const request of [{},{parameters:[target],expectedRevision:1},{settings:['constructor']},{parameters:[target,{parameter:'text',instanceId:id}]},{parameters:[{instanceId:id,parameter:'children'},{instanceId:child,parameter:'text'}]},{timings:[id]}])expect(()=>resetCompositionDefaults(document,schema,{expectedRevision:0,...request} as any)).toThrow();
 expect(document).toEqual(before);
});
