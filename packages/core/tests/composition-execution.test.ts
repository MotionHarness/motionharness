import {expect, it, vi} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {defineComponent, defineComposition, discoverComposition, field, Instance, useInstance, useNumberSampler} from '@motionharness/sdk';
import type {InstanceReference} from '@motionharness/sdk';
import {createCompositionDocument, editCompositionParameter, validateCompositionDocument} from '../src/composition/document.js';
import {CompositionView} from '../src/composition/runtime.js';
import {sampleCompositionOutputs} from '../src/composition/bake.js';
import {evaluateComponentAction, createComponentControl} from '../src/composition/component-editor.js';
import {createComputedEvaluator} from '../src/composition/computed.js';

it('ignores legacy validators and schema metadata across edits, rendering, reads, sampling and authored operations', () => {
  const validate = vi.fn(() => {throw new Error('Legacy validator must never execute');});
  const declared = defineComponent({id:'child', parameters:{
    needed:field.number({label:'Needed seconds',default:37.1}),
    clock:field.number({label:'Clock',default:0,animatable:true}),
  }, ...{validate}, computed:{clock:{parameter:'clock',evaluate:(_,{time})=>time}},
  actions:{read:{label:'Read',run:values=>[{type:'edit',parameter:'needed',value:values.needed+1}]}},
  controls:{budget:{label:'Budget',parameters:['needed'],component:()=>null}},
  component(){return createElement('span',null,useNumberSampler('clock')(.25));}});
  expect(declared.definition).not.toHaveProperty('validate');
  // Also exercise a definition from an old bundle, bypassing new SDK discovery.
  const child=Object.assign((props:any)=>createElement(declared,props),{definition:{...declared.definition,validate}});
  const root=defineComponent({id:'root',parameters:{child:field.component({label:'Child',component:child})},component({child:ref}){
    return createElement('div',{'data-clock':useInstance(ref).values.clock},createElement(Instance,{value:ref}));
  }});
  const composition=defineComposition({id:'legacy',component:root,width:100,height:100,fps:30,duration:2});
  const schema=discoverComposition(composition);
  expect(schema.components.child).not.toHaveProperty('validation');
  Object.assign(schema.components.child,{validation:true});
  const document=createCompositionDocument(schema),id=(document.instances[document.rootInstanceId].values.child as InstanceReference).$instance;
  const edited=editCompositionParameter(document,schema,{instanceId:id,parameter:'needed',value:99,expectedRevision:0});
  validateCompositionDocument(edited,schema);
  expect(renderToStaticMarkup(createElement(CompositionView,{composition,schema,document:edited,time:1}))).toContain('data-clock="1"');
  expect(sampleCompositionOutputs(composition,schema,edited,{targets:[{instanceId:id,output:'clock'}],start:0,end:1,sampleRate:1,expectedRevision:1})[0].values).toEqual([0,1]);
  expect(evaluateComponentAction(composition,schema,edited,{instanceId:id,action:'read',time:1,expectedRevision:1})).toMatchObject([{parameter:'needed',value:100}]);
  expect(createComponentControl(composition,schema,edited,{instanceId:id,control:'budget',time:1,expectedRevision:1,expectedBuildId:'build'}, {commit:async()=>{},invoke:async()=>{}}).props.values.needed).toBe(99);
  expect(validate).not.toHaveBeenCalled();
});

it.each([20,NaN,Infinity,'12'])('passes computed result %s through caches, dependency samples and rendering without checking its contract', value => {
  const component=defineComponent({id:'computed',parameters:{
    source:field.number({label:'Source',default:0,min:0,max:10}),
    copy:field.number({label:'Copy',default:0,min:0,max:10}),
  },computed:{source:{parameter:'source',evaluate:()=>value as number},copy:{parameter:'copy',dependencies:['source'],evaluate:(_,{sampleNumber})=>sampleNumber('source',.25)}},
  component({copy}){return createElement('span',null,String(copy));}});
  const composition=defineComposition({id:'computed',component,width:10,height:10,fps:30,duration:1}),schema=discoverComposition(composition),document=createCompositionDocument(schema),id=document.rootInstanceId;
  const evaluator=createComputedEvaluator(document.instances[id],schema,component,id);
  for(const time of [1,0,1])expect(evaluator.values(time)).toEqual({source:value,copy:value});
  expect(renderToStaticMarkup(createElement(CompositionView,{composition,schema,document,time:0}))).toContain(`<span>${String(value)}</span>`);
  expect(sampleCompositionOutputs(composition,schema,document,{targets:[{instanceId:id,output:'source'}],start:0,end:1,sampleRate:1,expectedRevision:0})[0].values).toEqual([value,value]);
  // Stored inputs still obey the document rules, including computed defaults.
  expect(()=>editCompositionParameter(document,schema,{instanceId:id,parameter:'source',value:20,expectedRevision:0})).toThrow();
});

it('reports actual computation failures in rendering and bake', () => {
  const component=defineComponent({id:'failure',parameters:{x:field.number({label:'X',default:0})},computed:{motion:{parameter:'x',evaluate(){throw new Error('Actual computation fault');}}},component:()=>null});
  const composition=defineComposition({id:'failure',component,width:10,height:10,fps:30,duration:1}),schema=discoverComposition(composition),document=createCompositionDocument(schema);
  expect(()=>renderToStaticMarkup(createElement(CompositionView,{composition,schema,document,time:0}))).toThrow(/Computed motion failed: Actual computation fault/);
  expect(()=>sampleCompositionOutputs(composition,schema,document,{targets:[{instanceId:document.rootInstanceId,output:'motion'}],start:0,end:1,sampleRate:1,expectedRevision:0})).toThrow(/Actual computation fault/);
});
