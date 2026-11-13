import assert from 'node:assert/strict';
import { test } from 'node:test';
import { repeatTransform } from '../dist/repeat.js';
test('repeat transforms compose linear position/angle steps and multiplicative scale without state',()=>{
 const options={from:{x:10,y:20,rotation:15,scaleX:2},step:{x:30,y:-5,rotation:10,scaleX:.5,scaleY:2}};
 const before=structuredClone(options);
 assert.deepEqual(repeatTransform(2,options),{x:70,y:10,rotation:35,scaleX:.5,scaleY:4});
 assert.deepEqual(repeatTransform(0,options),{x:10,y:20,rotation:15,scaleX:2,scaleY:1});
 assert.deepEqual(options,before);
 for(const index of [-1,.5,Infinity,Number.MAX_SAFE_INTEGER+1])assert.throws(()=>repeatTransform(index));
 for(const step of [{scaleX:Infinity},{x:NaN},{scaleY:1e300}])assert.throws(()=>repeatTransform(2,{step}));
});

test('repeat uses ordinary signed multiplication including zero and alternating mirrors',()=>{
 assert.equal(repeatTransform(0,{step:{scaleX:0}}).scaleX,1);
 assert.equal(repeatTransform(1,{step:{scaleX:0}}).scaleX,0);
 assert.equal(repeatTransform(3,{step:{scaleX:-1}}).scaleX,-1);
 assert.equal(repeatTransform(4,{step:{scaleX:-1}}).scaleX,1);
});
