import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { defineComponent, defineComposition, discoverComposition, field, dampedFollow, springFollow, sampleVelocity, Instance, useInstance } from '@motionharness/sdk';
import { createCompositionDocument, editCompositionParameter, setCompositionKeyframe } from '../src/composition/document.js';
import { createComputedEvaluator, evaluateComputedValues } from '../src/composition/computed.js';
import { CompositionView } from '../src/composition/runtime.js';
import { sampleCompositionOutputs } from '../src/composition/bake.js';

function fixture() {
 const Card=defineComponent({id:'card',parameters:{
  x:field.number({label:'X',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0,easing:'linear'},{time:1,value:10}]}}),
  strength:field.number({label:'Strength',default:1}),
  target:field.number({label:'Target',default:0}),tilt:field.number({label:'Tilt',default:0,animatable:true}),
 },computed:{
  target:{parameter:'target',dependencies:['x','strength'],evaluate:({strength},{time,sampleNumber})=>strength*sampleVelocity(time,t=>sampleNumber('x',t))},
  tilt:{parameter:'tilt',dependencies:['target'],evaluate:(_v,{time,sampleNumber})=>dampedFollow(time,t=>sampleNumber('target',t),{from:0,damping:6})},
 },component:({tilt})=>createElement('i',{'data-tilt':tilt})});
 const Root=defineComponent({id:'board',parameters:{card:field.component({label:'Card',component:Card,timing:{start:2,offset:.25}})},component:({card})=>createElement('main',{'data-shared-tilt':useInstance(card).values.tilt},createElement(Instance,{value:card}))});
 const composition=defineComposition({id:'motion',component:Root,width:100,height:100,fps:30,duration:5});
 const schema=discoverComposition(composition),document=createCompositionDocument(schema),id=(document.instances[document.rootInstanceId].values.card as {$instance:string}).$instance;
 return {Card,composition,schema,document,id};
}

it('samples only upstream outputs, reconstructs local response, and shares it with sibling readers and baking',()=>{
 const {Card,composition,schema,document,id}=fixture(),instance=document.instances[id];
 const evaluator=createComputedEvaluator(instance,schema,Card,id),value=evaluator.values(.75).tilt as number;
 expect(value).toBeCloseTo(10*(1-Math.exp(-6*.75)),10);
 for(const time of [2,.13,1.3,0,1.037])evaluator.values(time);
 expect(evaluator.values(.75).tilt).toBe(value);
 expect(evaluateComputedValues(instance,schema,Card,id,.75).tilt).toBe(value);
 const html=renderToStaticMarkup(createElement(CompositionView,{composition,schema,document,time:2.5}));
 expect(html).toContain(`data-shared-tilt="${value}"`);expect(html).toContain(`data-tilt="${value}"`);
 const baked=sampleCompositionOutputs(composition,schema,document,{targets:[{instanceId:id,output:'tilt'}],start:2.5,end:3,sampleRate:30,expectedRevision:document.revision});
 expect(baked[0].values[0]).toBe(value);
 document.settings.fps=60;
 expect(renderToStaticMarkup(createElement(CompositionView,{composition,schema,document,time:2.5}))).toBe(html);
});

it('recomputes response from edited tracks and parameters while retaining the old snapshot',()=>{
 const {Card,schema,document,id}=fixture(),old=createComputedEvaluator(document.instances[id],schema,Card,id),before=old.values(.75).tilt as number;
 const moved=setCompositionKeyframe(document,schema,{instanceId:id,parameter:'x',time:2.75,value:20,expectedRevision:document.revision});
 const after=evaluateComputedValues(moved.instances[id],schema,Card,id,.75).tilt as number;
 expect(after).toBeCloseTo(before*2,10);expect(old.values(.75).tilt).toBe(before);
 const stronger=editCompositionParameter(moved,schema,{instanceId:id,parameter:'strength',value:3,expectedRevision:moved.revision});
 expect(evaluateComputedValues(stronger.instances[id],schema,Card,id,.75).tilt).toBeCloseTo(after*3,10);
});

it('honors looped source tracks and independent baked upstream drivers',()=>{
 const {Card,schema,document,id}=fixture(),instance=document.instances[id];
 instance.tracks.x.loop={start:0,end:1,mode:'ping-pong'};
 expect(evaluateComputedValues(instance,schema,Card,id,1.5).target).toBeCloseTo(-10,10);
 instance.drivers={target:'static'};instance.values.target=4;
 expect(evaluateComputedValues(instance,schema,Card,id,.75).tilt).toBeCloseTo(4*(1-Math.exp(-6*.75)),10);
});

it('reports missing temporal dependencies and rejects temporal dependency cycles without recursion',()=>{
 const {Card,schema,document,id}=fixture();
 schema.components.card.outputs!.target.dependencies=['strength'];
 expect(()=>evaluateComputedValues(document.instances[id],schema,Card,id,.5)).toThrow(/declare x in dependencies/);
 schema.components.card.outputs!.target.dependencies=['x','tilt'];
 expect(()=>evaluateComputedValues(document.instances[id],schema,Card,id,.5)).toThrow(/dependency cycle/);
});

it('evaluates shared nonnumeric dependencies once per local time',()=>{
 let calls=0;
 const parameters:Record<string,ReturnType<typeof field.boolean>>={seed:field.boolean({label:'Seed',default:true})};
 const computed:Record<string,any>={};
 for(let index=0;index<18;index++){
  const name=`b${index}`,dependencies=index===0?['seed']:index===1?['b0']:[`b${index-1}`,`b${index-2}`];
  parameters[name]=field.boolean({label:name,default:false});
  computed[name]={parameter:name,dependencies,evaluate:(values:Record<string,boolean>)=>{calls++;return dependencies.every(key=>values[key]);}};
 }
 const component=defineComponent({id:'boolean-dag',parameters,computed,component:()=>null});
 const schema=discoverComposition(defineComposition({id:'boolean-motion',component,width:100,height:100,duration:2,fps:30})),document=createCompositionDocument(schema),id=document.rootInstanceId;
 const evaluator=createComputedEvaluator(document.instances[id],schema,component,id);
 expect(evaluator.values(0).b17).toBe(true);expect(calls).toBe(18);
 calls=0;expect(evaluator.values(1).b17).toBe(true);expect(calls).toBe(18);
});

it('does not evict still-needed cached samples while a long spring response scans its trajectory',()=>{
 const sampledTimes:number[]=[];
 const component=defineComponent({id:'spring-chain',parameters:{
  x:field.number({label:'X',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0,easing:'linear'},{time:60,value:100}]}}),
  b:field.number({label:'B',default:0}),c:field.number({label:'C',default:0}),
 },computed:{
  b:{parameter:'b',dependencies:['x'],evaluate:(_,{time,sampleNumber})=>{sampledTimes.push(time);return springFollow(time,t=>sampleNumber('x',t));}},
  c:{parameter:'c',dependencies:['b'],evaluate:(_,{time,sampleNumber})=>springFollow(time,t=>sampleNumber('b',t))},
 },component:()=>null});
 const schema=discoverComposition(defineComposition({id:'long-motion',component,width:100,height:100,duration:60,fps:30})),document=createCompositionDocument(schema),id=document.rootInstanceId;
 const fresh=()=>createComputedEvaluator(document.instances[id],schema,component,id),evaluator=fresh();
 evaluator.values(35);sampledTimes.length=0;
 const next=evaluator.values(35+1/30);
 // This interior sample is in the retained cache before the next complete scan.
 // Immediate FIFO eviction used to invalidate it before the scan reached it.
 expect(sampledTimes).not.toContain(20);
 expect(next).toEqual(fresh().values(35+1/30));
 expect(evaluator.values(.37)).toEqual(fresh().values(.37));
 expect(evaluator.values(35+1/30)).toEqual(next);
});
