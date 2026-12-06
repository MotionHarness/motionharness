import {expect,it} from 'vitest';import {createElement} from 'react';import {renderToStaticMarkup} from 'react-dom/server';
import {defineComponent,defineComposition,discoverComposition,field,followNumber,useNumberSampler,useTime} from '@motionharness/sdk';
import {createCompositionDocument,editCompositionParameter} from '../src/composition/document.js';import {CompositionView} from '../src/composition/runtime.js';
it('samples declared keyframes and loops at delayed local time through ordinary React props',()=>{
 function Follower({source}:{source:(time:number)=>number}){return createElement('span',{'data-position':followNumber(useTime(),source,{delay:.25,offset:5})});}
 const Root=defineComponent({id:'root',parameters:{x:field.number({label:'X',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:100}],loop:{start:0,end:1,mode:'repeat'}}})},component(){return createElement(Follower,{source:useNumberSampler('x')});}});
 const composition=defineComposition({id:'follow',component:Root,width:100,height:100,fps:30,duration:3}),schema=discoverComposition(composition),document=createCompositionDocument(schema);
 const render=(time:number,doc=document)=>renderToStaticMarkup(createElement(CompositionView,{composition,schema,document:doc,time}));
 expect(render(1.5)).toContain('data-position="30"');expect(render(.1)).toContain('data-position="5"');
 const edited=editCompositionParameter(document,schema,{instanceId:document.rootInstanceId,parameter:'x',time:.25,value:60,expectedRevision:0});expect(render(1.5,edited)).toContain('data-position="65"');
});
it('sampling evaluates the source at sampled time rather than only at the playhead',()=>{
 const Root=defineComponent({id:'root',parameters:{x:field.number({label:'X',default:1})},computed:{x:{parameter:'x',evaluate:(_,{time})=>time}},component(){return createElement('span',null,followNumber(useTime(),useNumberSampler('x'),{delay:.5}));}});
 const composition=defineComposition({id:'validation',component:Root,width:1,height:1,fps:30,duration:2}),schema=discoverComposition(composition),document=createCompositionDocument(schema);
 expect(renderToStaticMarkup(createElement(CompositionView,{composition,schema,document,time:1}))).toContain('<span>0.5</span>');
});
