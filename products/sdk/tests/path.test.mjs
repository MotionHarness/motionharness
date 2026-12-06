import assert from 'node:assert/strict';import {test} from 'node:test';
import {pointAtFraction,bindPathEndpoints,pathData,trimPath} from '../dist/path.js';
test('anchors honor bounds, normalized origin and CSS scale/rotation/translation order',()=>{
 assert.deepEqual(pointAtFraction({x:10,y:20,width:100,height:40},{x:1,y:.5}),{x:110,y:40});
 const p=pointAtFraction({x:10,y:20,width:100,height:40},{x:1,y:.5},{transform:{x:5,y:7,scaleX:2,scaleY:1,rotation:90}});assert(Math.abs(p.x-65)<1e-10);assert(Math.abs(p.y-147)<1e-10);
 assert.deepEqual(pointAtFraction({x:0,y:0,width:20,height:10},{x:0,y:0},{origin:{x:0,y:0}}),{x:0,y:0});
 assert.throws(()=>pointAtFraction({x:0,y:0,width:-1,height:2}));
});
test('path generation and endpoint binding preserve control points and input identity',()=>{
 const points=[{x:0,y:0},{x:10,y:20},{x:30,y:20},{x:40,y:0}],before=structuredClone(points);
 assert.equal(pathData(points,{kind:'cubic',start:{x:1,y:2},end:{x:50,y:60}}),'M 1 2 C 10 20 30 20 50 60');assert.deepEqual(points,before);
 assert.equal(pathData([{x:0,y:0},{x:10,y:0}],{closed:true}),'M 0 0 L 10 0 Z');assert.equal(pathData([]),'');
 assert.throws(()=>pathData(points.slice(0,3),{kind:'cubic'}));assert.throws(()=>bindPathEndpoints([],{end:{x:0,y:0}}));
});
test('stroke trimming clamps ranges, wraps offsets and completely hides empty strokes',()=>{
 assert.deepEqual(trimPath({start:.25,end:.75,offset:.5}),{pathLength:1,strokeDasharray:'0.5 0.5',strokeDashoffset:-.75,strokeOpacity:1});
 assert.equal(trimPath({start:.8,end:.2}).strokeOpacity,0);assert.equal(trimPath({start:-1,end:2}).strokeDasharray,'1 0');assert.equal(trimPath({offset:-.25}).strokeDashoffset,-.75);assert.throws(()=>trimPath({offset:Infinity}));
});
