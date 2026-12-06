import assert from 'node:assert/strict';
import {test} from 'node:test';
import {resolveVideoTime} from '../dist/video-time.js';
test('video source time supports offsets, positive/zero/reverse rates and explicit hold without playback state',()=>{
 assert.equal(resolveVideoTime(2),2);assert.equal(resolveVideoTime(2,{startFrom:.5,playbackRate:2}),4.5);
 assert.equal(resolveVideoTime(2,{startFrom:3,playbackRate:-1}),1);assert.equal(resolveVideoTime(4,{startFrom:3,playbackRate:-1}),0);
 assert.equal(resolveVideoTime(2,{startFrom:.5,playbackRate:0}),.5);
 for(const time of [2,5,.1,2])assert.equal(resolveVideoTime(time,{startFrom:3,playbackRate:2,holdAt:.75}),.75);
 assert.equal(resolveVideoTime(.25,{startFrom:-1}),0);
 for(const input of [{holdAt:-1},{playbackRate:Infinity},{startFrom:NaN}])assert.throws(()=>resolveVideoTime(1,input));
 assert.throws(()=>resolveVideoTime(Number.MAX_VALUE,{playbackRate:2}));assert.throws(()=>resolveVideoTime(NaN));
});
