import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {Graphic,defineContainerComponent,defineComposition,discoverComposition,basicGraphicPresets} from '../dist/index.js';
import {RuntimeProvider} from '../dist/authoring-runtime.js';
const Container=defineContainerComponent({id:'group',component:Graphic,presets:basicGraphicPresets,initialItems:[{kind:'text'}]});
const defaults=Object.fromEntries(Object.entries(Container.definition.parameters).map(([key,value])=>[key,value.default]));
test('containers expose normal instance collections, presets and independent timing',()=>{
 const schema=discoverComposition(defineComposition({id:'group-test',component:Container,width:800,height:450,fps:30,duration:3}));
 const items=schema.components.group.parameters.items;
 assert.equal(items.componentId,'mh.graphic');assert.equal(items.editableTiming,true);assert.deepEqual(items.initialItems,[{kind:'text'}]);assert.equal(items.presets.ellipse.values.kind,'ellipse');
 assert.equal(Object.hasOwn(Container.definition,'validate'),false);
});
test('row and grid layout preserve instance identities and inherit MotionHarness time',()=>{
 const refs=['a','b','c'].map($instance=>({$instance})),calls=[];
 const runtime={time:1.25,renderInstance:(ref,time)=>{calls.push([ref.$instance,time]);return createElement('span',null,ref.$instance);}};
 const render=values=>renderToStaticMarkup(createElement(RuntimeProvider,{value:runtime},createElement(Container,{...defaults,items:refs,...values})));
 const grid=render({layout:'cells-grid',columns:2,cellWidth:100,cellHeight:50,gap:10,clip:true});
 assert.match(grid,/display:grid/);assert.match(grid,/grid-template-columns:repeat\(2, 100px\)/);assert.match(grid,/gap:10px/);assert.match(grid,/overflow:hidden/);
 assert.deepEqual(calls,[['a',1.25],['b',1.25],['c',1.25]]);
 const row=render({layout:'cells-row',cellWidth:100,gap:10});assert.match(row,/display:flex;flex-direction:row/);
 const free=render({layout:'free'});assert.doesNotMatch(free,/left:176px/);assert.match(free,/<span>a<\/span><span>b<\/span><span>c<\/span>/);
});
