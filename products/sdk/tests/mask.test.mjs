import assert from 'node:assert/strict';import {test} from 'node:test';import {maskCoverage} from '../dist/mask.js';
test('mask coverage applies opacity before inversion and validates inputs',()=>{
 assert.equal(maskCoverage(.5,{opacity:.5}),.25);assert.equal(maskCoverage(.5,{opacity:.5,inverted:true}),.75);
 assert.equal(maskCoverage(0,{inverted:true}),1);assert.equal(maskCoverage(1,{inverted:true}),0);assert.equal(maskCoverage(2),1);assert.equal(maskCoverage(-1),0);
 for(const options of [{opacity:-1},{opacity:2},{opacity:NaN},{inverted:'yes'}])assert.throws(()=>maskCoverage(.5,options));assert.throws(()=>maskCoverage(Infinity));
});
