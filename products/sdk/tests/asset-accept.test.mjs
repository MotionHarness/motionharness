import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assetAccepts, defineComponent, defineComposition, discoverComposition, field } from '../dist/index.js';
const image = {$asset:'a'.repeat(64),kind:'image',name:'photo.png'};
function schema(accept) {
  return discoverComposition(defineComposition({id:'media',width:10,height:10,fps:30,duration:1,
    component:defineComponent({id:'root',parameters:{asset:field.asset({label:'Media',accept,default:image})},component:()=>null})}));
}
test('accepts explicit mixed-media contracts and keeps single-kind declarations compatible',()=>{
  assert.deepEqual(schema(['video','image']).components.root.parameters.asset.accept,['image','video']);
  assert.equal(schema('image').components.root.parameters.asset.accept,'image');
  assert.equal(assetAccepts(['image','video'],'font'),false);
  for(const invalid of [[],['image','image'],['image','binary'],'video',undefined])assert.throws(()=>schema(invalid));
});
test('exposes one managed GPU canvas entry point',async()=>{
  const sdk=await import('../dist/index.js');
  assert.ok(sdk.GpuCanvas);
  assert.equal(Object.hasOwn(sdk,'GpuGraphCanvas'),false);
});
