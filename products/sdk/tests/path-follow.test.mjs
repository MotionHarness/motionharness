import assert from 'node:assert/strict';import {test} from 'node:test';import {createPathSampler,followPath} from '../dist/path-follow.js';
test('path following composes tangent orientation, fixed rotation and offsets without state',()=>{
 const path={length:100,sample:p=>({x:p*100,y:p*50,angle:30})};
 assert.deepEqual(followPath(path,.5,{orientToPath:true,rotationOffset:15,offset:{x:5,y:-5}}),{x:55,y:20,rotation:45});
 assert.deepEqual(followPath(path,.5,{rotation:90,rotationOffset:10}),{x:50,y:25,rotation:100});
 assert.throws(()=>followPath(path,NaN));assert.throws(()=>followPath(path,.5,{rotationOffset:Infinity}));
 assert.throws(()=>createPathSampler('M0 0 L1 0'),/browser Runtime/);
});
