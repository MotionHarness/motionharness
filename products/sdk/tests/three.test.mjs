import assert from 'node:assert/strict';
import {test} from 'node:test';
import {materialColor} from '../dist/three.js';
import {Color} from 'three';

test('MotionHarness colors map to standard Three RGB and explicit material alpha without stale colors',()=>{
  for(const [input,rgb,opacity]of [['#ff0000ff','#ff0000',1],['#0f08','#00ff00',136/255],['rgb(0 0 255 / 50%)','#0000ff',128/255],['transparent','#000000',0]]){
    const paint=materialColor(input);assert.deepEqual(paint,{color:rgb,opacity,transparent:opacity<1});
    assert.equal('#'+new Color(paint.color).getHexString(),rgb);
  }
  assert.throws(()=>materialColor('var(--brand)'),/Unsupported color/);
});
