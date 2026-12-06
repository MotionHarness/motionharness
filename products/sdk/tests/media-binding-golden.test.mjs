import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {defineComponent,defineComposition,discoverComposition} from '../dist/index.js';
const vectors=JSON.parse(await readFile(new URL('../../../packages/edit-kernel/tests/fixtures/media-binding-golden.json',import.meta.url),'utf8'));
test('SDK and Rust accept the same audio/video binding role types',()=>{
 for(const {binding,role,kind,valid} of vectors.cases){
  const run=()=>discoverComposition(defineComposition({id:'bindings',width:100,height:100,fps:30,duration:1,component:defineComponent({id:'scene',parameters:{asset:vectors.parameters.asset,probe:vectors.parameters[kind]},[binding]:{asset:'asset',[role]:'probe'},component:()=>null})}));
  if(valid)assert.doesNotThrow(run,`${binding}.${role} -> ${kind}`);else assert.throws(run,undefined,`${binding}.${role} -> ${kind}`);
 }
});
