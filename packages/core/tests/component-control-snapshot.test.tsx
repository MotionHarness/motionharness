import {afterEach,expect,it,vi} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {defineComponent,defineComposition,discoverComposition,field} from '@motionharness/sdk';
import * as documentModule from '../src/composition/document.js';
import {createComponentControl} from '../src/composition/component-editor.js';
afterEach(()=>vi.restoreAllMocks());
it('validates a bound control snapshot once while reusing reads across native fields',()=>{
 let readValues:unknown[]=[];
 const Root=defineComponent({id:'root',parameters:{amount:field.number({label:'Amount',default:2}),secret:field.number({label:'Secret',default:3})},controls:{panel:{label:'Panel',parameters:['amount'],component(props){
  const ref={$instance:props.instanceId};readValues=[props.read(ref),props.read(ref)];
  return createElement('div',null,props.renderField(ref,'amount'),props.renderField(ref,'amount'));
 } }},component:()=>null});
 const composition=defineComposition({id:'control',component:Root,width:10,height:10,fps:30,duration:1}),schema=discoverComposition(composition),document=documentModule.createCompositionDocument(schema);
 const validate=vi.spyOn(documentModule,'validateCompositionDocument');
 const view=createComponentControl(composition,schema,document,{instanceId:document.rootInstanceId,time:0,expectedRevision:0,expectedBuildId:'b',control:'panel'},{renderField:(_ref,_name,_parameter,value)=>createElement('span',null,String(value)),commit:async()=>{},invoke:async()=>{}});
 expect(renderToStaticMarkup(view)).toBe('<div><span>2</span><span>2</span></div>');expect(validate).toHaveBeenCalledTimes(1);expect(readValues[0]).toBe(readValues[1]);expect(Object.isFrozen(readValues[0])).toBe(true);
});
