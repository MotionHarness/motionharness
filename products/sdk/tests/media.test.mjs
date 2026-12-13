import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {Color} from 'three';
import * as sdk from '../dist/index.js';
import {assetAccepts,defineComponent,defineComposition,discoverComposition,field} from '../dist/index.js';
import {defineFont,normalizeFontDefinitions,fontDefinitionKey} from '../dist/fonts.js';
import {resolveVideoTime} from '../dist/video-time.js';
import {materialColor} from '../dist/three.js';
import {Canvas,GpuCanvas,DefinitionBoundary,RuntimeProvider} from '../dist/authoring-runtime.js';

const image={$asset:'a'.repeat(64),kind:'image',name:'photo.png'};
const fontAsset={$asset:'a'.repeat(64),kind:'font',name:'font.woff2'};
const assetSchema=accept=>discoverComposition(defineComposition({id:'media',width:10,height:10,fps:30,duration:1,component:defineComponent({id:'root',parameters:{asset:field.asset({label:'Media',accept,default:image})},component:()=>null})}));

test('accepts explicit mixed-media contracts and keeps single-kind declarations compatible',()=>{
 assert.deepEqual(assetSchema(['video','image']).components.root.parameters.asset.accept,['image','video']);
 assert.equal(assetSchema('image').components.root.parameters.asset.accept,'image');
 assert.equal(assetAccepts(['image','video'],'font'),false);
 for(const invalid of [[],['image','image'],['image','binary'],'video',undefined])assert.throws(()=>assetSchema(invalid));
});
test('exposes one managed GPU canvas entry point',()=>{
 assert.ok(sdk.GpuCanvas);assert.equal(Object.hasOwn(sdk,'GpuGraphCanvas'),false);
});
test('font declarations normalize immutable faces and validate matching/CSS identity',()=>{
 const font=defineFont({family:' Brand ',faces:[{asset:fontAsset},{asset:fontAsset,weight:900,style:'italic'}],cssVariable:'--mh-font-brand'});
 assert.equal(font.family,'Brand');assert.equal(font.faces[0].weight,400);assert.equal(font.faces[0].style,'normal');assert(Object.isFrozen(font.faces[0].asset));
 assert.equal(fontDefinitionKey(font),fontDefinitionKey({...font,faces:[...font.faces].reverse()}));
 for(const definition of [{family:'',faces:[{asset:fontAsset}]},{family:'Brand',faces:[]},{family:'Brand',faces:[{asset:fontAsset,weight:0}]},{family:'Brand',faces:[{asset:fontAsset,style:'bad'}]},{family:'Brand',faces:[{asset:fontAsset},{asset:fontAsset}]},{family:'Brand',faces:[{asset:fontAsset}],cssVariable:'--bad'},{family:'Brand',faces:[{asset:{...fontAsset,kind:'image'}}]}])assert.throws(()=>defineFont(definition));
 assert.throws(()=>normalizeFontDefinitions([font,{...font,family:'brand'}]));assert.throws(()=>normalizeFontDefinitions([font,{...font,family:'Other'}]));
});
test('SDK and Rust accept the same audio/video binding role types',async()=>{
 const vectors=JSON.parse(await readFile(new URL('../../../packages/edit-kernel/tests/fixtures/media-binding-golden.json',import.meta.url),'utf8'));
 for(const {binding,role,kind,valid} of vectors.cases){
  const run=()=>discoverComposition(defineComposition({id:'bindings',width:100,height:100,fps:30,duration:1,component:defineComponent({id:'scene',parameters:{asset:vectors.parameters.asset,probe:vectors.parameters[kind]},[binding]:{asset:'asset',[role]:'probe'},component:()=>null})}));
  if(valid)assert.doesNotThrow(run,`${binding}.${role}:${kind}`);else assert.throws(run,undefined,`${binding}.${role}:${kind}`);
 }
});
test('video source time supports offsets, positive/zero/reverse rates and explicit hold without playback state',()=>{
 assert.equal(resolveVideoTime(2),2);assert.equal(resolveVideoTime(2,{startFrom:.5,playbackRate:2}),4.5);
 assert.equal(resolveVideoTime(2,{startFrom:3,playbackRate:-1}),1);assert.equal(resolveVideoTime(4,{startFrom:3,playbackRate:-1}),0);
 assert.equal(resolveVideoTime(2,{startFrom:.5,playbackRate:0}),.5);
 for(const time of [2,5,.1,2])assert.equal(resolveVideoTime(time,{startFrom:3,playbackRate:2,holdAt:.75}),.75);
 assert.equal(resolveVideoTime(.25,{startFrom:-1}),0);
 for(const input of [{holdAt:-1},{playbackRate:Infinity},{startFrom:NaN}])assert.throws(()=>resolveVideoTime(1,input));
 assert.throws(()=>resolveVideoTime(Number.MAX_VALUE,{playbackRate:2}));assert.throws(()=>resolveVideoTime(NaN));
});
test('MotionHarness colors map to standard Three RGB and explicit material alpha without stale colors',()=>{
 for(const [input,rgb,opacity] of [['#ff0000ff','#ff0000',1],['#0f08','#00ff00',136/255],['rgb(0 0 255 / 50%)','#0000ff',128/255],['transparent','#000000',0]]){
  const paint=materialColor(input);assert.deepEqual(paint,{color:rgb,opacity,transparent:opacity<1});
  assert.equal('#'+new Color(paint.color).getHexString(),rgb);
 }
 assert.throws(()=>materialColor('var(--brand)'),/Unsupported color/);
});
const canvasRuntime={time:0,instanceId:'glyphs',definitionId:'glyph',instanceEntry:true,renderInstance:()=>null,frames:{signal:new AbortController().signal}};
test('drawing surfaces preserve the active instance without changing author pointer events',()=>{
 for(const Component of [Canvas,GpuCanvas]){
  const drawing=Component===Canvas?{draw(){}}:{inputs:{},graph:{}};
  const html=renderToStaticMarkup(createElement(RuntimeProvider,{value:canvasRuntime},createElement(Component,{width:100,height:80,...drawing,style:{pointerEvents:'none'}})));
  assert.match(html,/data-mh-owner="glyphs"/);assert.match(html,/pointer-events:none/);
 }
});
test('drawing surfaces in ordinary JSX definitions do not claim a parent instance',()=>{
 const html=renderToStaticMarkup(createElement(RuntimeProvider,{value:canvasRuntime},createElement(DefinitionBoundary,{id:'other'},createElement(Canvas,{width:100,height:80,draw(){}}))));
 assert.doesNotMatch(html,/data-mh-owner/);
});
