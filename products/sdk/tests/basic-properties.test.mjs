import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {basicTransformParameters,basicTransformValue,applyTransformOffset,changeBasicAnchor,BASIC_AXES,defineComponent,defineComposition,discoverComposition,Layer,Graphic,defineMediaComponent,defineContainerComponent} from '../dist/index.js';
import {RuntimeProvider} from '../dist/authoring-runtime.js';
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
 const render=v=>renderToStaticMarkup(createElement(RuntimeProvider,{value:runtime},createElement(Layer,{value:v,bindings:"parameters"},'Title')));
 assert.match(render(value),/data-mh-layer="one"/);assert.match(render({...value,x:10}),/data-mh-layer="one"/);assert.match(renderToStaticMarkup(createElement(RuntimeProvider,{value:runtime},createElement(Layer,{value}))),/computed-or-readonly/);
 assert.match(renderToStaticMarkup(createElement(Layer,{value})) ,/transform-origin:0px 0px/);
});
test('new graphics, media and containers share independent base properties',()=>{
 const Media=defineMediaComponent({id:'media',asset:{$asset:'a'.repeat(64),kind:'image',name:'image.png'}}),Group=defineContainerComponent({id:'group',component:Graphic});
 for(const component of [Graphic,Media,Group]){const schema=discoverComposition(defineComposition({id:'test',width:800,height:450,fps:30,duration:3,component})),p=schema.components[schema.rootComponentId].parameters;assert.equal(p.geometry,undefined);for(const axis of [...BASIC_AXES,'width','height'])assert.equal(p[axis].basicProperty,axis);}
});
test('a Layer presents its offset on the editable boundary without modifying base values or ownership',()=>{
 const value=basicTransformValue({x:20,y:30,rotation:10,anchorX:40,anchorY:12}),before={...value};
 const offset={x:5,y:-2,rotation:3},shown=applyTransformOffset(value,offset);
 const runtime={instanceId:'card',time:1,projectTime:1,renderInstance:()=>null,readonlyParameters:['tilt'],numericAnimations:Object.fromEntries(BASIC_AXES.map(axis=>[axis,{value:value[axis],animated:false}]))};
 const html=renderToStaticMarkup(createElement(RuntimeProvider,{value:runtime},createElement(Layer,{value,offset,bindings:'parameters'})));
 assert.deepEqual(value,before);assert.equal(shown.rotation,13);
 assert.match(html,/translate\(25px, 28px\) rotate\(13deg\)/);
 assert.match(html,/data-mh-transform-offset="\{&quot;x&quot;:5,&quot;y&quot;:-2,&quot;rotation&quot;:3\}"/);
 assert.match(html,/data-mh-layer="card"/);assert.doesNotMatch(html,/data-mh-readonly/);
 assert.match(html,/transform-origin:40px 12px/);
 assert.throws(()=>applyTransformOffset(value,{rotation:Infinity}));
});

test('pixel pivots remain fixed when box size changes',()=>{
 const value=basicTransformValue({width:250,height:80,anchorX:125,anchorY:40});
 for(const width of [250,500]){
  const html=renderToStaticMarkup(createElement(Layer,{value:{...value,width}}));
  assert.match(html,/transform-origin:125px 40px/);
 }
});

test('the unified Layer binds structured geometry explicitly without guessing value ownership', async () => {
  const {createElement}=await import('react');const {renderToStaticMarkup}=await import('react-dom/server');
  const {Layer,geometryValue}=await import('../dist/index.js');const {RuntimeProvider}=await import('../dist/host.js');
  const value=geometryValue({x:20,y:30,width:100,height:60,anchorX:40,anchorY:20});
  const runtime={time:0,instanceId:'box',parameterKinds:{placement:'geometry'},settings:{width:800,height:450,fps:30,duration:1},renderInstance:()=>null};
  const render=(props)=>renderToStaticMarkup(createElement(RuntimeProvider,{value:runtime},createElement(Layer,props)));
  const html=render({value,binding:'placement'});assert.match(html,/data-mh-geometry-editable="true"/);assert.match(html,/left:20px/);assert.match(html,/transform-origin:40px 20px/);
  assert.match(render({value}),/data-mh-geometry-editable="false"/);
  assert.throws(()=>render({value,binding:'missing'}),/declared geometry parameter/);
});
