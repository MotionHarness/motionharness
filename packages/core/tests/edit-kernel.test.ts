import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { defineComponent, defineComposition, discoverComposition, field, geometryValue, changeGeometryAnchor, resizeGeometry, type GeometryValue } from '@motionharness/sdk';
import { createCompositionDocument } from '../src/composition/document.js';
import { editCompositionGeometry } from '../src/composition/geometry.js';
import { editCompositionEffects } from '../src/composition/effects.js';
import { kernelCall } from '../src/composition/edit-kernel.js';

const vectors = JSON.parse(readFileSync(new URL('../../../products/cli/tests/fixtures/domain-contract.json', import.meta.url), 'utf8'));
function normalize(document: any) {
  const ids = new Map<string, string>();
  Object.keys(document.instances ?? {}).forEach((id, index) => ids.set(id, `instance-${index}`));
  function visit(value: any): any {
    if (typeof value === 'string') {
      if (ids.has(value)) return ids.get(value);
      if (/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)) {
        const id = `generated-${ids.size}`; ids.set(value, id); return id;
      }
    }
    if (Array.isArray(value)) return value.map(visit);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
      .sort(([a], [b]) => (ids.get(a) ?? a) < (ids.get(b) ?? b) ? -1 : (ids.get(a) ?? a) > (ids.get(b) ?? b) ? 1 : 0)
      .map(([key, value]) => [ids.get(key) ?? key, visit(value)]));
    return value;
  }
  return visit(document);
}

it('WASM preserves the same document contracts exercised by native Rust', () => {
  for (const sample of vectors.cases) {
    const run = () => kernelCall({ operation: 'mutate', command: sample.operation, document: sample.document ?? vectors.document, schema: vectors.schema, request: sample.request });
    if (sample.error) expect(run, sample.operation).toThrow();
    else expect(normalize(run()), sample.operation).toEqual(normalize(sample.result));
  }
});

it('WASM returns structured batch failures and never mutates the input document', () => {
  const document = structuredClone(vectors.document), original = structuredClone(document);
  const run = () => kernelCall({ operation: 'mutate', command: 'batch', document, schema: vectors.schema,
    request: { expectedRevision: document.revision, operations: [{ type: 'rename', title: 'Draft' }, { type: 'unknown' }] } });
  expect(run).toThrowError(expect.objectContaining({ operationIndex: 2 }));
  expect(document).toEqual(original);
});

it('WASM accepts the SDK color subset and explicit mixed media, rejecting contextual values', () => {
  for (const value of ['#abc','#abcd','#12345678','rgb(100% 0% 50% / 25%)','rgba(255,0,0,.5)','transparent']) expect(()=>kernelCall({operation:'validateParameter',field:{kind:'color'},value,path:'color'})).not.toThrow();
  for (const value of ['var(--color)','currentColor','#ggg','rgb(1e2 0 0)']) expect(()=>kernelCall({operation:'validateParameter',field:{kind:'color'},value,path:'color'})).toThrow();
  for (const kind of ['image','video']) expect(()=>kernelCall({operation:'validateParameter',field:{kind:'asset',accept:['image','video']},value:{$asset:'a'.repeat(64),kind,name:'original'},path:'asset'})).not.toThrow();
  expect(()=>kernelCall({operation:'validateParameter',field:{kind:'asset',accept:['image','video']},value:{$asset:'a'.repeat(64),kind:'font',name:'font'},path:'asset'})).toThrow();
});
it('WASM geometry edits match SDK CSS coordinates for external pivots, rotation and both units', () => {
  const settings={width:800,height:450,fps:30,duration:2};
  for (const unit of ['px','composition-percent'] as const) {
    const value=geometryValue({x:20,y:30,width:100,height:60,anchorX:120,anchorY:-15,rotation:27,scaleX:1.7,scaleY:.4,unit});
    const Root=defineComponent({id:'root',parameters:{box:field.geometry({label:'Box',default:value})},component:()=>null});
    const schema=discoverComposition(defineComposition({id:'geometry-contract',component:Root,...settings})),document=createCompositionDocument(schema),instanceId=document.rootInstanceId;
    const cases=[{request:{operation:'anchor' as const,anchor:{x:-25,y:90}},expected:changeGeometryAnchor(value,{x:-25,y:90},settings)},
      {request:{operation:'resize' as const,width:120,fixedFraction:{x:1,y:.5}},expected:resizeGeometry(value,{width:120,fixedFraction:{x:1,y:.5}},settings)},
      {request:{operation:'resize' as const,width:120},expected:resizeGeometry(value,{width:120},settings)}];
    for (const sample of cases) { const next=editCompositionGeometry(document,schema,{instanceId,parameter:'box',expectedRevision:0,...sample.request}); const actual=next.instances[instanceId].values.box as GeometryValue; for (const [key,expected] of Object.entries(sample.expected)) if (typeof expected==='number') expect(actual[key as keyof GeometryValue]).toBeCloseTo(expected,9); else expect(actual[key as keyof GeometryValue]).toBe(expected); }
  }
});
it('WASM blend modes reject nonexistent intensity and mix fields atomically', () => {
  const Root=defineComponent({id:'root',parameters:{fx:field.effects({label:'Effects',initial:[{type:'blend-mode'}]})},component:()=>null});
  const schema=discoverComposition(defineComposition({id:'effect-contract',component:Root,width:10,height:10,fps:30,duration:1})),document=createCompositionDocument(schema),before=structuredClone(document),instanceId=document.rootInstanceId,effectId=(document.instances[document.rootInstanceId].values.fx as {id:string}[])[0].id;
  expect(()=>editCompositionEffects(document,schema,{instanceId,parameter:'fx',effectId,operation:'set',name:'intensity',value:.5,expectedRevision:0})).toThrow(/Unknown effect parameter/);
  expect(document).toEqual(before);
  expect(()=>editCompositionEffects(document,schema,{instanceId,parameter:'fx',effectId,operation:'set',name:'mix',value:.5,expectedRevision:0})).toThrow(/Unknown effect parameter/);
});
