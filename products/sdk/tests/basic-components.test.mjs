import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {
  Graphic,Layer,BASIC_AXES,basicGraphicPresets,basicTransformParameters,basicTransformValue,
  applyTransformOffset,changeBasicAnchor,createEffect,defineComponent,defineComposition,
  defineContainerComponent,defineMediaComponent,defineTextComponent,discoverComposition,field,geometryValue,
} from '../dist/index.js';
import {RuntimeProvider} from '../dist/authoring-runtime.js';

const paramsDefaults = component => Object.fromEntries(Object.entries(component.definition.parameters).map(([k,v]) => [k, v.default]));
const graphicDefaults = paramsDefaults(Graphic);
const Container = defineContainerComponent({id:'group',component:Graphic,presets:basicGraphicPresets,initialItems:[{kind:'text'}]});
const containerDefaults = paramsDefaults(Container);
const mediaAsset = kind => ({$asset:'a'.repeat(64),kind,name:kind==='video'?'clip.mp4':'picture.gif'});

test('containers expose normal instance collections, presets and independent timing',()=>{
 const schema=discoverComposition(defineComposition({id:'group-test',component:Container,width:800,height:450,fps:30,duration:3}));
 const items=schema.components.group.parameters.items;
 assert.equal(items.componentId,'mh.graphic');assert.equal(items.editableTiming,true);assert.deepEqual(items.initialItems,[{kind:'text'}]);assert.equal(items.presets.ellipse.values.kind,'ellipse');
 assert.equal(Object.hasOwn(Container.definition,'validate'),false);
});
test('row and grid layout preserve instance identities and inherit MotionHarness time',()=>{
 const refs=['a','b','c'].map($instance=>({$instance})),calls=[];
 const runtime={time:1.25,renderInstance:(ref,time)=>{calls.push([ref.$instance,time]);return createElement('span',null,ref.$instance);}};
 const render=values=>renderToStaticMarkup(createElement(RuntimeProvider,{value:runtime},createElement(Container,{...containerDefaults,items:refs,...values})));
 const grid=render({layout:'cells-grid',columns:2,cellWidth:100,cellHeight:50,gap:10,clip:true});
 assert.match(grid,/display:grid/);assert.match(grid,/grid-template-columns:repeat\(2, 100px\)/);assert.match(grid,/gap:10px/);assert.match(grid,/overflow:hidden/);
 assert.deepEqual(calls,[['a',1.25],['b',1.25],['c',1.25]]);
 assert.match(render({layout:'cells-row',cellWidth:100,gap:10}),/display:flex;flex-direction:row/);
 const free=render({layout:'free'});assert.doesNotMatch(free,/left:176px/);assert.match(free,/<span>a<\/span><span>b<\/span><span>c<\/span>/);
});
test('basic graphics render as ordinary React with explicit editable geometry',()=>{
 const text=renderToStaticMarkup(createElement(Graphic,{...graphicDefaults,kind:'text',text:'<safe>\nTitle',fontSize:36}));
 assert.match(text,/&lt;safe&gt;/);assert.match(text,/font-size:36px/);assert.match(text,/white-space:pre-wrap/);assert.match(text,/width:240px/);
 const ellipse=renderToStaticMarkup(createElement(Graphic,{...graphicDefaults,kind:'ellipse'}));assert.match(ellipse,/border-radius:50%/);assert.doesNotMatch(ellipse,/>文字</);
 assert.match(renderToStaticMarkup(createElement(Graphic,{...graphicDefaults,kind:'rectangle',radius:12})),/border-radius:12px/);
});
test('the same standard presets are discoverable in an authored list',()=>{
 const Root=defineComponent({id:'root',parameters:{graphics:field.componentList({label:'Graphics',component:Graphic,presets:basicGraphicPresets})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'basic',component:Root,width:800,height:450,fps:30,duration:3}));
 assert.deepEqual(Object.keys(schema.components.root.parameters.graphics.presets),['text','rectangle','ellipse']);
 assert.equal(schema.components['mh.graphic'].parameters.x.kind,'number');assert.equal(schema.components['mh.graphic'].parameters.opacity.animatable,true);
});
test('text layout and shape borders remain editable ordinary CSS',()=>{
 const text=renderToStaticMarkup(createElement(Graphic,{...graphicDefaults,kind:'text',verticalAlign:'bottom',align:'right',lineHeight:1.6}));
 assert.match(text,/align-items:flex-end/);assert.match(text,/justify-content:flex-end/);assert.match(text,/line-height:1.6/);
 assert.match(renderToStaticMarkup(createElement(Graphic,{...graphicDefaults,stroke:'#ff0000',strokeWidth:3})),/border:3px solid #ff0000/);
});
test('typewriter uses graphemes and MotionHarness time, while counters use declared animated values',()=>{
 const render=(time,props)=>renderToStaticMarkup(createElement(RuntimeProvider,{value:{time,renderInstance:()=>null}},createElement(Graphic,{...graphicDefaults,kind:'text',...props})));
 const props={text:'👩‍👩‍👧‍👧AB',revealEnabled:true,reveal:1/3,cursor:true,cursorText:'_',blinkRate:1};
 const on=render(0,props),off=render(0.6,props);assert.match(on,/👩‍👩‍👧‍👧<span aria-hidden="true">_<\/span>/);assert.doesNotMatch(off,/aria-hidden/);assert.doesNotMatch(on,/AB/);assert.equal(render(0,props),on);
 assert.match(render(0,{textSource:'counter',counter:1234.5,decimals:2,prefix:'$',suffix:' USD'}),/\$1,234.50 USD/);
 assert.equal(Object.hasOwn(Graphic.definition,'validate'),false);assert.equal(Graphic.definition.parameters.counter.animatable,true);assert.equal(Graphic.definition.parameters.reveal.animatable,true);
});
test('font-backed text resolves the prepared font without losing editable geometry ownership',()=>{
 const font={$asset:'f'.repeat(64),kind:'font',name:'brand.woff2'},Text=defineTextComponent({id:'brand-title',font});
 assert.doesNotThrow(()=>discoverComposition(defineComposition({id:'font-text',component:Text,width:800,height:450,fps:30,duration:3})));
 const values=paramsDefaults(Text),resolved=[];
 const runtime={time:0,instanceId:'title-instance',definitionId:'brand-title',instanceEntry:true,numericAnimations:Object.fromEntries(Object.entries(values).filter(([,v])=>typeof v==='number').map(([n,v])=>[n,{value:v,animated:false}])),renderInstance:()=>null,resources:{url:()=>'',fontFamily:ref=>{resolved.push(ref);return 'prepared-brand-font';}}};
 const html=renderToStaticMarkup(createElement(RuntimeProvider,{value:runtime},createElement(Text,{...values,text:'Brand'})));
 assert.deepEqual(resolved,[font]);assert.match(html,/font-family:prepared-brand-font/);assert.match(html,/data-mh-layer="title-instance"/);
 assert.throws(()=>defineTextComponent({id:'bad',font:{...font,kind:'image'}}),/font original/);
});
test('standard graphic effects wrap content inside its editable geometry and fill its box',()=>{
 const html=renderToStaticMarkup(createElement(Graphic,{...graphicDefaults,effects:[createEffect({type:'blur',params:{radius:6}},'blur')]}));
 assert.match(html,/data-mh-basic=/);assert.match(html,/width:100%;height:100%/);assert.match(html,/filter:blur\(6px\)/);
 assert.ok(html.indexOf('data-mh-basic=')<html.indexOf('data-mh-effect="blur"'));
});
function renderMedia(kind,values={},animated=false){
 const Media=defineMediaComponent({id:`test-${kind}`,asset:mediaAsset(kind)});
 const runtime={time:2,renderInstance:()=>null,resources:{url:()=>'blob:prepared',fontFamily:()=>'font',isAnimatedImage:()=>animated},frames:{signal:new AbortController().signal,track(){}}};
 return renderToStaticMarkup(createElement(RuntimeProvider,{value:runtime},createElement(Media,{...paramsDefaults(Media),...values})));
}
test('media wrappers use prepared resources, fitting and explicit geometry',()=>{
 assert.match(renderMedia('image',{fit:'cover',opacity:0.4}),/object-fit:cover/);assert.match(renderMedia('image'),/src="blob:prepared"/);assert.match(renderMedia('image'),/width:320px/);
 const schema=discoverComposition(defineComposition({id:'test',component:defineMediaComponent({id:'image',asset:mediaAsset('image')}),width:800,height:450,fps:30,duration:3}));
 assert.equal(schema.components.image.parameters.asset.accept,'image');
 assert.throws(()=>defineMediaComponent({id:'bad',asset:mediaAsset('font')}),/image or video/);
});
test('video and animated image wrappers share MotionHarness time mapping and never enable native playback',()=>{
 for(const [kind,animated,marker] of [['video',false,'video'],['image',true,'gif']]){
  const moving=renderMedia(kind,{startFrom:1,playbackRate:2,loop:true},animated);assert.match(moving,new RegExp(`data-mh-${marker}-time="5"`));
  assert.match(renderMedia(kind,{hold:true,holdAt:0.25},animated),new RegExp(`data-mh-${marker}-time="0.25"`));
  assert.doesNotMatch(moving,/autoplay|controls="|loop="/);
 }
});
test('media crop offsets and content scaling do not change the editable outer geometry',()=>{
 const html=renderMedia('image',{cropX:20,cropY:-10,contentScale:1.5,radius:12});
 assert.match(html,/object-position:70% 40%/);assert.match(html,/transform:scale\(1.5\)/);assert.match(html,/border-radius:12px/);assert.match(html,/width:320px/);
});
test('basic properties are independent numeric contracts, including unbounded anchors',()=>{
 const parameters=basicTransformParameters({animations:{y:{keyframes:[{time:0,value:24},{time:1,value:0}]},opacity:{keyframes:[{time:0,value:0},{time:.3,value:1}]}}});
 const schema=discoverComposition(defineComposition({id:'basics',width:100,height:100,fps:30,duration:2,component:defineComponent({id:'root',parameters,component:()=>null})}));
 for(const axis of BASIC_AXES){assert.equal(schema.components.root.parameters[axis].kind,'number');assert.equal(schema.components.root.parameters[axis].basicProperty,axis);}
 assert.equal(parameters.y.defaultAnimation.keyframes[1].time,1);assert.equal(parameters.opacity.defaultAnimation.keyframes[1].time,.3);assert.equal(parameters.anchorX.min,undefined);assert.equal(parameters.anchorX.max,undefined);
});
test('moving an anchor preserves pixels under skew, rotation and nonuniform scale, including external pivots',()=>{
 const value=basicTransformValue({x:20,y:30,scaleX:1.7,scaleY:.6,rotation:73,skew:27,anchorX:125,anchorY:40}),next=changeBasicAnchor(value,{x:-100,y:104});
 const point=(v,x,y)=>{const ax=v.anchorX,ay=v.anchorY,a=v.rotation*Math.PI/180;return [v.x+ax+((x-ax)*v.scaleX+Math.tan(v.skew*Math.PI/180)*(y-ay)*v.scaleY)*Math.cos(a)-(y-ay)*v.scaleY*Math.sin(a),v.y+ay+((x-ax)*v.scaleX+Math.tan(v.skew*Math.PI/180)*(y-ay)*v.scaleY)*Math.sin(a)+(y-ay)*v.scaleY*Math.cos(a)];};
 for(const p of [[0,0],[250,0],[0,80],[250,80]])point(value,...p).forEach((n,i)=>assert(Math.abs(n-point(next,...p)[i])<1e-8));
});
test('Layer edits only explicitly bound parameters',()=>{
 const value=basicTransformValue({}),runtime={instanceId:'one',time:0,projectTime:0,renderInstance:()=>null,numericAnimations:Object.fromEntries(BASIC_AXES.map(axis=>[axis,{value:value[axis],animated:false}]))};
 const render=v=>renderToStaticMarkup(createElement(RuntimeProvider,{value:runtime},createElement(Layer,{value:v,bindings:'parameters'},'Title')));
 assert.match(render(value),/data-mh-layer="one"/);assert.match(render({...value,x:10}),/data-mh-layer="one"/);assert.match(renderToStaticMarkup(createElement(RuntimeProvider,{value:runtime},createElement(Layer,{value}))),/computed-or-readonly/);
 assert.match(renderToStaticMarkup(createElement(Layer,{value})),/transform-origin:0px 0px/);
});
test('new graphics, media and containers share independent base properties',()=>{
 const Media=defineMediaComponent({id:'media',asset:mediaAsset('image')}),Group=defineContainerComponent({id:'group',component:Graphic});
 for(const component of [Graphic,Media,Group]){const schema=discoverComposition(defineComposition({id:'test',width:800,height:450,fps:30,duration:3,component})),p=schema.components[schema.rootComponentId].parameters;assert.equal(p.geometry,undefined);for(const axis of [...BASIC_AXES,'width','height'])assert.equal(p[axis].basicProperty,axis);}
});
test('a Layer presents its offset on the editable boundary without modifying base values or ownership',()=>{
 const value=basicTransformValue({x:20,y:30,rotation:10,anchorX:40,anchorY:12}),before={...value};
 const offset={x:5,y:-2,rotation:3},shown=applyTransformOffset(value,offset);
 const runtime={instanceId:'card',time:1,projectTime:1,renderInstance:()=>null,readonlyParameters:['tilt'],numericAnimations:Object.fromEntries(BASIC_AXES.map(axis=>[axis,{value:value[axis],animated:false}]))};
 const html=renderToStaticMarkup(createElement(RuntimeProvider,{value:runtime},createElement(Layer,{value,offset,bindings:'parameters'})));
 assert.deepEqual(value,before);assert.equal(shown.rotation,13);
 assert.match(html,/translate\(25px, 28px\) rotate\(13deg\)/);assert.match(html,/data-mh-transform-offset="\{&quot;x&quot;:5,&quot;y&quot;:-2,&quot;rotation&quot;:3\}"/);
 assert.match(html,/data-mh-layer="card"/);assert.doesNotMatch(html,/data-mh-readonly/);assert.match(html,/transform-origin:40px 12px/);
 assert.throws(()=>applyTransformOffset(value,{rotation:Infinity}));
});
test('pixel pivots remain fixed when box size changes',()=>{
 const value=basicTransformValue({width:250,height:80,anchorX:125,anchorY:40});
 for(const width of [250,500])assert.match(renderToStaticMarkup(createElement(Layer,{value:{...value,width}})),/transform-origin:125px 40px/);
});
test('the unified Layer binds structured geometry explicitly without guessing value ownership',()=>{
 const value=geometryValue({x:20,y:30,width:100,height:60,anchorX:40,anchorY:20});
 const runtime={time:0,instanceId:'box',parameterKinds:{placement:'geometry'},settings:{width:800,height:450,fps:30,duration:1},renderInstance:()=>null};
 const render=props=>renderToStaticMarkup(createElement(RuntimeProvider,{value:runtime},createElement(Layer,props)));
 const html=render({value,binding:'placement'});assert.match(html,/data-mh-geometry-editable="true"/);assert.match(html,/left:20px/);assert.match(html,/transform-origin:40px 20px/);
 assert.match(render({value}),/data-mh-geometry-editable="false"/);
 assert.throws(()=>render({value,binding:'missing'}),/declared geometry parameter/);
});
