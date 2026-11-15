import assert from 'node:assert/strict';import {test} from 'node:test';
import {EFFECT_DEFINITIONS,createEffect,validateEffectStack,effectAssetReferences} from '../dist/effects.js';
test('all built-in effect defaults validate and instances retain independent parameter objects',()=>{
 const stack=Object.keys(EFFECT_DEFINITIONS).map((type,index)=>createEffect({type},String(index)));validateEffectStack(stack);assert.equal(stack.length,15);
 const a=createEffect({type:'blur'},'a'),b=createEffect({type:'blur'},'b');a.params.radius=9;assert.equal(b.params.radius,4);assert(Object.isFrozen(EFFECT_DEFINITIONS.blur.radius));
 for(const spec of [{type:'bad'},{type:'blur',params:{radius:-1}},{type:'blur',intensity:2},{type:'blur',mix:.5},{type:'blur',unknown:1},{type:'blur',enabled:null},{type:'blur',intensity:null},{type:'blur',params:null},{type:'blur',params:{unknown:1}}])assert.throws(()=>createEffect(spec,'bad'));
 assert.throws(()=>validateEffectStack([a,{...b,id:'a'}]));
 assert.throws(()=>validateEffectStack([{...a,mix:.5}]),/Unknown effect field/);
});
test('managed texture/frame originals are collected explicitly and invalid asset tracks rejected',()=>{
 const asset={$asset:'a'.repeat(64),kind:'image',name:'texture.png'},effect=createEffect({type:'texture-overlay',params:{asset}},'texture');
 assert.deepEqual(effectAssetReferences([effect]),[asset]);
 effect.tracks={asset:{keyframes:[{id:'key',time:0,value:'bad',easing:'linear'}]}};assert.throws(()=>validateEffectStack([effect]));
});
test('box-relative effect stacks accept full-size dimensions but reject arbitrary CSS sizes',async()=>{
 const {EffectStack}=await import('../dist/effect-stack.js');
 assert.equal(EffectStack({effects:[],width:'100%',height:'100%'}).props.style.width,'100%');
 assert.throws(()=>EffectStack({effects:[],width:'auto',height:100}),/dimensions/);
 assert.throws(()=>EffectStack({effects:[],width:0,height:100}),/dimensions/);
});

test('blend mode has one boolean switch and rejects obsolete intensity fields and tracks',async()=>{
 const {effectParameter}=await import('../dist/effects.js');
 const blend=createEffect({type:'blend-mode',params:{mode:'screen'}},'blend');
 assert.equal(Object.hasOwn(blend,'intensity'),false);
 for(const intensity of [0,.5,1]){
  assert.throws(()=>createEffect({type:'blend-mode',intensity},'bad'),/no intensity/);
  assert.throws(()=>validateEffectStack([{...blend,intensity}]),/no intensity/);
 }
 assert.throws(()=>effectParameter('blend-mode','intensity'),/Unknown effect parameter/);
 assert.throws(()=>validateEffectStack([{...blend,tracks:{intensity:{keyframes:[{id:'a',time:0,value:0,easing:'linear'},{id:'b',time:1,value:1,easing:'linear'}]}}}]),/Unknown effect parameter/);
 validateEffectStack([{...blend,tracks:{enabled:{keyframes:[{id:'a',time:0,value:false,easing:'linear'},{id:'b',time:1,value:true,easing:'linear'}]}}}]);
});

test('effect keyframes reject persistent grouping metadata',()=>{
 const effect=createEffect({type:'blur'},'blur');
 effect.tracks={radius:{keyframes:[{id:'key',time:0,value:1,easing:'linear',groupId:'old'}]}};
 assert.throws(()=>validateEffectStack([effect]),/Invalid effect keyframe/);
});
