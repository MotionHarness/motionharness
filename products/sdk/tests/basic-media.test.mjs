import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {defineMediaComponent,defineComposition,discoverComposition} from '../dist/index.js';
import {RuntimeProvider} from '../dist/authoring-runtime.js';
const asset=kind=>({$asset:'a'.repeat(64),kind,name:kind==='video'?'clip.mp4':'picture.gif'});
function render(kind,values={},animated=false){
 const Media=defineMediaComponent({id:`test-${kind}`,asset:asset(kind)}),defaults=Object.fromEntries(Object.entries(Media.definition.parameters).map(([key,field])=>[key,field.default]));
 const runtime={time:2,renderInstance:()=>null,resources:{url:()=> 'blob:prepared',fontFamily:()=> 'font',isAnimatedImage:()=>animated},frames:{signal:new AbortController().signal,track(){}}};
 return renderToStaticMarkup(createElement(RuntimeProvider,{value:runtime},createElement(Media,{...defaults,...values})));
}
test('media wrappers use prepared resources, fitting and explicit geometry',()=>{
 assert.match(render('image',{fit:'cover',opacity:0.4}),/object-fit:cover/);assert.match(render('image'),/src="blob:prepared"/);assert.match(render('image'),/width:320px/);
 const Component=defineMediaComponent({id:'image',asset:asset('image')});const schema=discoverComposition(defineComposition({id:'test',component:Component,width:800,height:450,fps:30,duration:3}));assert.equal(schema.components.image.parameters.asset.accept,'image');
 assert.throws(()=>defineMediaComponent({id:'bad',asset:asset('font')}),/image or video/);
});
test('video and animated image wrappers share MotionHarness time mapping and never enable native playback',()=>{
 for(const [kind,animated,marker] of [['video',false,'video'],['image',true,'gif']]){
  const moving=render(kind,{startFrom:1,playbackRate:2,loop:true},animated);assert.match(moving,new RegExp(`data-mh-${marker}-time="5"`));
  const held=render(kind,{hold:true,holdAt:0.25},animated);assert.match(held,new RegExp(`data-mh-${marker}-time="0.25"`));
  assert.doesNotMatch(moving,/autoplay|controls="|loop="/);
 }
});
test('media crop offsets and content scaling do not change the editable outer geometry',()=>{
 const html=render('image',{cropX:20,cropY:-10,contentScale:1.5,radius:12});
 assert.match(html,/object-position:70% 40%/);assert.match(html,/transform:scale\(1.5\)/);assert.match(html,/border-radius:12px/);assert.match(html,/width:320px/);
});
