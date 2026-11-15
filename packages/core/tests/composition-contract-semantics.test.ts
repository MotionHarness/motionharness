import {expect,it} from 'vitest';
import {defineComponent,defineComposition,discoverComposition,field,normalizeColor} from '@motionharness/sdk';
import {evaluateKeyframes} from '../src/composition/keyframes.js';
import {createCompositionDocument} from '../src/composition/document.js';
import {evaluateComputedValues} from '../src/composition/computed.js';
it('uses outgoing easing including the exact start of a step-start interval',()=>{
 const keys=[{time:0,value:0,easing:'step-start' as const},{time:1,value:10,easing:'linear' as const}];
 expect(evaluateKeyframes(keys,-.01)).toBe(0);expect(evaluateKeyframes(keys,0)).toBe(10);
});
it('interpolates every accepted portable color syntax with the same alpha convention',()=>{
 expect(normalizeColor('#fff')).toBe('#ffffffff');expect(normalizeColor('rgba(255, 0, 0, .5)')).toBe('#ff000080');
 expect(evaluateKeyframes([{time:0,value:'#f00'},{time:1,value:'rgb(0 0 255)'}],.5)).toBe('#800080ff');
 expect(()=>field.color({label:'Color',default:'var(--theme)'})).toThrow(/Unsupported color/);
});
it('resolves explicit computed dependencies and fails on cycles',()=>{
 const component=defineComponent({id:'computed',parameters:{a:field.number({label:'A',default:2}),b:field.number({label:'B',default:0}),c:field.number({label:'C',default:0})},computed:{c:{parameter:'c',dependencies:['b'],evaluate:({b})=>b+1},b:{parameter:'b',dependencies:['a'],evaluate:({a})=>a*3}},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'test',component,width:10,height:10,fps:30,duration:1}));const doc=createCompositionDocument(schema),id=doc.rootInstanceId;
 expect(evaluateComputedValues(doc.instances[id],schema,component,id,0)).toMatchObject({b:6,c:7});
 schema.components.computed.outputs!.b.dependencies=['c'];
 expect(()=>evaluateComputedValues(doc.instances[id],schema,component,id,0)).toThrow(/cycle/);
});
it('reads immutable sibling snapshots without changing ownership or visibility',async()=>{
 const React=await import('react'),{renderToStaticMarkup}=await import('react-dom/server'),{Instance,useInstance}=await import('@motionharness/sdk'),{CompositionView}=await import('../src/composition/runtime.js');
 const Child=defineComponent({id:'child',parameters:{x:field.number({label:'X',default:5})},component:({x})=>React.createElement('span',null,x)});
 const Root=defineComponent({id:'root',parameters:{a:field.component({label:'A',component:Child,timing:{start:1,offset:.5}}),b:field.component({label:'B',component:Child})},component({a,b}){const snapshot=useInstance(a);expect(Object.isFrozen(snapshot.values)).toBe(true);return React.createElement('div',{'data-read-time':snapshot.time,'data-read-visible':String(snapshot.visible),'data-read-value':snapshot.values.x},React.createElement(Instance,{value:b}));}});
 const composition=defineComposition({id:'snapshot',component:Root,width:10,height:10,fps:30,duration:3}),schema=discoverComposition(composition),doc=createCompositionDocument(schema),a=(doc.instances[doc.rootInstanceId].values.a as {$instance:string}).$instance;
 doc.instances[a].visible=false;
 const html=renderToStaticMarkup(React.createElement(CompositionView,{composition,schema,document:doc,time:2}));
 expect(html).toContain('data-read-time="1.5"');expect(html).toContain('data-read-visible="false"');expect(html).toContain('data-read-value="5"');expect(html).toContain('<span>5</span>');
});
it('returns independent values without computed outputs and never freezes saved values',()=>{
 const component=defineComponent({id:'owned-values',parameters:{
  rows:field.table({label:'Rows',identity:'key',columns:{key:field.text({label:'Key',default:'a'}),amount:field.number({label:'Amount',default:2})},initialRows:[{key:'a',amount:2}]}),
  shown:field.boolean({label:'Shown',default:true,animatable:true}),
 },component:()=>null});
 const schema=discoverComposition(defineComposition({id:'owned-values',component,width:10,height:10,fps:30,duration:2}));
 const document=createCompositionDocument(schema),id=document.rootInstanceId,instance=document.instances[id],before=structuredClone(instance);
 const first=evaluateComputedValues(instance,schema,component,id,1);
 (first.rows as any[])[0].values.amount=99;
 const second=evaluateComputedValues(instance,schema,component,id,0);
 expect((second.rows as any[])[0].values.amount).toBe(2);
 expect(Object.isFrozen(instance.values.rows)).toBe(false);
 expect(instance).toEqual(before);
});
