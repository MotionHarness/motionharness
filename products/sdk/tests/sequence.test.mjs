import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sequenceItemProgress } from '../dist/sequence.js';
test('sequence progress supports staggered windows, count growth and bounded easing',()=>{
 const timing={duration:2,stagger:.5,spacing:'fit'};
 assert.equal(sequenceItemProgress(1,1,2,{duration:Number.MIN_VALUE,stagger:Number.MIN_VALUE}),1);
 assert.equal(sequenceItemProgress(.5,0,3,timing),1);
 assert.equal(sequenceItemProgress(.5,1,3,timing),.5);
 assert.equal(sequenceItemProgress(.5,2,3,timing),0);
 assert.equal(sequenceItemProgress(.5,0,1,timing),.5);
 for(let i=0;i<100;i++){assert.equal(sequenceItemProgress(0,i,100,{...timing,spacing:'fixed'}),0);assert.equal(sequenceItemProgress(1,i,100,{...timing,spacing:'fixed'}),1);}
 assert.equal(sequenceItemProgress(.5,0,1,{duration:1,easing:'quad-in'}),.25);
 for(const values of [[NaN,0,1,timing],[.5,1,1,timing],[.5,0,0,timing],[.5,0,1,{duration:0}],[.5,0,1,{duration:1,stagger:-1}]])assert.throws(()=>sequenceItemProgress(...values));
});
