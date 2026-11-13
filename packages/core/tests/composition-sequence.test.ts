import { expect,it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { defineComponent,defineComposition,discoverComposition,field,Instance,Sequence,useSequenceProgress,type InstanceReference } from '@motionharness/sdk';
import { createCompositionDocument,editCompositionParameter,evaluateInstanceValues } from '../src/composition/document.js';
import { generateCompositionSequence } from '../src/composition/sequence.js';
import { importCompositionTable } from '../src/composition/table.js';
import { CompositionView } from '../src/composition/runtime.js';
const timing={duration:2,stagger:.5,spacing:'fit' as const};
function fixture(){
 const Row=defineComponent({id:'row',parameters:{mode:field.select({label:'Progress composition',default:'scale',options:[{label:'Scale',value:'scale'},{label:'Override',value:'override'}] as const}),code:field.text({label:'Code',default:''}),reveal:field.number({label:'Reveal',default:1,min:0,max:1,animatable:true})},component({mode,reveal}){return createElement('span',{'data-progress':useSequenceProgress({mode,value:reveal})});}});
 const Root=defineComponent({id:'root',parameters:{progress:field.number({label:'Progress',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:2,value:1}]}}),rows:field.componentList({label:'Rows',component:Row,initialItems:[{code:'a'},{code:'b'},{code:'c'}]})},component({rows,progress}){return createElement(Sequence,{progress,timing},rows.map(row=>createElement(Instance,{key:row.$instance,value:row})));}});
 const composition=defineComposition({id:'sequence',component:Root,width:100,height:100,fps:30,duration:3}),schema=discoverComposition(composition),document=createCompositionDocument(schema),id=document.rootInstanceId;
 const request={instanceId:id,parameter:'rows',progress:'progress',itemProgress:'reveal',timing,modeParameter:'mode',start:0,end:2,expectedRevision:0};return {composition,schema,document,id,request};
}
it('runtime maps overall progress, honors static row scaling and switches to independent generated tracks',()=>{
 const {composition,schema,document,id,request}=fixture(),refs=document.instances[id].values.rows as InstanceReference[];
 const adjusted=editCompositionParameter(document,schema,{instanceId:refs[1].$instance,parameter:'reveal',value:.5,expectedRevision:0});
 const before=renderToStaticMarkup(createElement(CompositionView,{composition,schema,document:adjusted,time:1}));expect(before).toContain('data-progress="0.25"');
 const generated=generateCompositionSequence(adjusted,schema,{...request,expectedRevision:1});
 expect(renderToStaticMarkup(createElement(CompositionView,{composition,schema,document:generated,time:1}))).toBe(before);
 const globalChanged=editCompositionParameter(generated,schema,{instanceId:id,parameter:'progress',time:1,value:0,expectedRevision:2});
 expect(renderToStaticMarkup(createElement(CompositionView,{composition,schema,document:globalChanged,time:1}))).toBe(before);
});
it('incremental import/generation retains existing tracks and only initializes missing stable instances',()=>{
 const {schema,document,id,request}=fixture(),generated=generateCompositionSequence(document,schema,request),old=generated.instances[id].values.rows as InstanceReference[];
 const imported=importCompositionTable(generated,schema,{instanceId:id,parameter:'rows',identity:'code',rows:[{code:'c'},{code:'b'},{code:'d'}],expectedRevision:1});
 const result=generateCompositionSequence(imported,schema,{...request,expectedRevision:2});
 expect(result.instances[old[1].$instance].tracks).toEqual(generated.instances[old[1].$instance].tracks);expect(result.instances[old[2].$instance].tracks).toEqual(generated.instances[old[2].$instance].tracks);
 const ids=result.instances[id].values.rows as InstanceReference[];expect(result.instances[ids[2].$instance].tracks.reveal.keyframes.length).toBeGreaterThan(2);
 expect(evaluateInstanceValues(result.instances[ids[2].$instance],schema,1).reveal).toBe(0);
 expect(document.revision).toBe(0);
});
it('rejects unsafe or invalid generation requests without mutating the document',()=>{
 const {schema,document,request}=fixture(),before=structuredClone(document);
 for(const extra of [{expectedRevision:1},{end:4},{start:2,end:1},{sampleRate:1e9},{progress:'constructor'},{itemProgress:'code'},{timing:{duration:1,stagger:-1}}])expect(()=>generateCompositionSequence(document,schema,{...request,...extra})).toThrow();
 expect(document).toEqual(before);
});
it('plain React data rows can use Sequence without persistent component instances',()=>{
 const Bar=()=>createElement('span',{'data-progress':useSequenceProgress()});
 const output=renderToStaticMarkup(createElement(Sequence,{progress:.5,timing},['a','b','c'].map(id=>createElement(Bar,{key:id}))));
 expect(output).toBe('<span data-progress="1"></span><span data-progress="0.5"></span><span data-progress="0"></span>');
});
