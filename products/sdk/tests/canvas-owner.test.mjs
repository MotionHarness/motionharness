import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {Canvas,GpuCanvas,DefinitionBoundary,RuntimeProvider} from '../dist/authoring-runtime.js';

const runtime={time:0,instanceId:'glyphs',definitionId:'glyph',instanceEntry:true,renderInstance:()=>null,frames:{signal:new AbortController().signal}};
test('drawing surfaces preserve the active instance without changing author pointer events',()=>{
 for(const Component of [Canvas,GpuCanvas]){
  const drawing=Component===Canvas?{draw(){}}:{inputs:{},graph:{}};
  const html=renderToStaticMarkup(createElement(RuntimeProvider,{value:runtime},createElement(Component,{width:100,height:80,...drawing,style:{pointerEvents:'none'}})));
  assert.match(html,/data-mh-owner="glyphs"/);assert.match(html,/pointer-events:none/);
 }
});
test('drawing surfaces in ordinary JSX definitions do not claim a parent instance',()=>{
 const html=renderToStaticMarkup(createElement(RuntimeProvider,{value:runtime},createElement(DefinitionBoundary,{id:'other'},createElement(Canvas,{width:100,height:80,draw(){}}))));
 assert.doesNotMatch(html,/data-mh-owner/);
});
