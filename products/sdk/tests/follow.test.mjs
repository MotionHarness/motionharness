import assert from 'node:assert/strict';import {test} from 'node:test';
import {followNumber} from '../dist/follow.js';
test('follow resamples a source at delayed time, clamps the pre-start and adds offset without accumulated state',()=>{
 const calls=[],source=time=>{calls.push(time);return time*time*10;};
 assert.equal(followNumber(2,source,{delay:.5,offset:3}),25.5);
 assert.equal(followNumber(.2,source,{delay:.5,offset:3}),3);
 assert.equal(followNumber(2,source,{delay:.5,offset:3}),25.5);assert.deepEqual(calls,[1.5,0,1.5]);
 for(const call of [()=>followNumber(1,source,{delay:-1}),()=>followNumber(NaN,source),()=>followNumber(1,()=>NaN),()=>followNumber(1,()=>Number.MAX_VALUE,{offset:Number.MAX_VALUE})])assert.throws(call);
});
