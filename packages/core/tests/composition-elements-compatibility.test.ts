import {expect,it,vi} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {defineComponent,defineComposition,discoverComposition} from '@motionharness/sdk';
vi.mock('@motionharness/sdk/host',async original=>({...await original<object>(),textContract:undefined}));
import {createCompositionDocument} from '../src/composition/document.js';
import {CompositionView} from '../src/composition/runtime.js';

it('keeps existing compositions runnable when their locked SDK lacks native text',()=>{
  const component=defineComponent({id:'old-root',parameters:{},component:()=>createElement('div',null,'Existing project')});
  const composition=defineComposition({id:'old-project',component,width:100,height:100,fps:30,duration:1});
  const schema=discoverComposition(composition);delete schema.components['mh.text'];
  const document=createCompositionDocument(schema);
  expect(renderToStaticMarkup(createElement(CompositionView,{composition,schema,document,time:0}))).toContain('Existing project');
});
