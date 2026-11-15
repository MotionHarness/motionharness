import {expect, it, vi} from 'vitest';
import {defineComponent, defineComposition, discoverComposition, field} from '@motionharness/sdk';
import {createCompositionDocument, editCompositionParameter, validateCompositionDocument} from '../src/composition/document.js';

function fixture() {
  const component = defineComponent({id:'validation-boundary', parameters:{
    value:field.number({label:'Value', default:2, min:0, max:10, animatable:true}),
  }, component:()=>null});
  const schema = discoverComposition(defineComposition({id:'validation-boundary', component, width:100, height:100, fps:30, duration:2}));
  const document = createCompositionDocument(schema);
  return {schema, document, instance:document.instances[document.rootInstanceId]};
}

it('revalidates nested in-place changes even when document identity and revision are unchanged', () => {
  const {schema, document, instance} = fixture();
  validateCompositionDocument(document, schema);
  instance.values.value = 20;
  for (let i=0;i<2;i++) expect(()=>validateCompositionDocument(document, schema)).toThrow();
  instance.values.value = 2;
  expect(()=>validateCompositionDocument(document, schema)).not.toThrow();
  instance.timing.start = Number.NaN;
  expect(()=>validateCompositionDocument(document, schema)).toThrow();
});

it('revalidates when schema contents change', () => {
  const {schema, document} = fixture();
  validateCompositionDocument(document, schema);
  (schema.components['validation-boundary'].parameters.value as {max?:number}).max = 1;
  expect(()=>validateCompositionDocument(document, schema)).toThrow();
});

it('preserves edits, undo snapshots and independent projects without retaining mutable results', () => {
  const a = fixture(), b = fixture();
  const before = structuredClone(a.document);
  validateCompositionDocument(a.document, a.schema);
  const edited = editCompositionParameter(a.document, a.schema, {instanceId:a.document.rootInstanceId, parameter:'value', value:7, expectedRevision:a.document.revision});
  for (const doc of [edited, before, a.document, structuredClone(edited)]) expect(()=>validateCompositionDocument(doc,a.schema)).not.toThrow();
  b.instance.values.value = -1;
  expect(()=>validateCompositionDocument(b.document,b.schema)).toThrow();
  expect(a.document).toEqual(before);
  expect(()=>validateCompositionDocument(a.document,a.schema)).not.toThrow();
});

it('evaluates author computations at each requested time without a frame constraint gate', async () => {
  const React = await import('react');
  const {renderToStaticMarkup} = await import('react-dom/server');
  const {CompositionView} = await import('../src/composition/runtime.js');
  const component = defineComponent({id:'frame-validation', parameters:{value:field.number({label:'Value', default:0})},
    computed:{clock:{parameter:'value', evaluate:(_,{time})=>time}},
    component:({value})=>React.createElement('span',null,value)});
  const composition=defineComposition({id:'frame-validation',component,width:100,height:100,fps:30,duration:2});
  const schema=discoverComposition(composition),document=createCompositionDocument(schema);
  const frame=(time:number)=>renderToStaticMarkup(React.createElement(CompositionView,{composition,schema,document,time}));
  expect(()=>frame(0)).not.toThrow();
  expect(frame(1.5)).toContain('<span>1.5</span>');
  expect(()=>frame(.5)).not.toThrow();
});


it('reuses only the last successful exact input across frames',async()=>{
 const {schema,document,instance}=fixture();
 await Promise.resolve();
 const encode=vi.spyOn(TextEncoder.prototype,'encode');
 try{
  validateCompositionDocument(document,schema);
  const initial=encode.mock.calls.length;
  validateCompositionDocument(document,schema);expect(encode.mock.calls.length).toBe(initial);
  await Promise.resolve();
  validateCompositionDocument(document,schema);expect(encode.mock.calls.length).toBe(initial);
  const other=fixture();validateCompositionDocument(other.document,other.schema);
  const afterOther=encode.mock.calls.length;validateCompositionDocument(document,schema);
  expect(encode.mock.calls.length).toBeGreaterThan(afterOther);
  instance.values.value=20;
  expect(()=>validateCompositionDocument(document,schema)).toThrow();
  expect(()=>validateCompositionDocument(document,schema)).toThrow();
 }finally{encode.mockRestore();}
});
