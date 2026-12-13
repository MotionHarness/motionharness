import assert from 'node:assert/strict';
import {test} from 'node:test';
import {geometryValue,convertGeometryUnit,resizeGeometry,changeGeometryAnchor,geometryPointAtFraction,geometryStyle} from '../dist/geometry.js';
import {pointAtFraction,bindPathEndpoints,pathData,trimPath} from '../dist/path.js';
import {createPathSampler,followPath} from '../dist/path-follow.js';
import {maskCoverage} from '../dist/mask.js';

const reference={width:400,height:200};
test('geometry units preserve pixel bounds and locked aspect uses physical dimensions',()=>{
 const px=geometryValue({x:100,y:50,width:80,height:40,aspectLocked:true}),percent=convertGeometryUnit(px,'composition-percent',reference);assert.equal(percent.width,20);assert.equal(percent.height,20);assert.deepEqual(convertGeometryUnit(percent,'px',reference),px);
 const resized=resizeGeometry(percent,{width:40},reference);assert.equal(resized.width,40);assert.equal(resized.height,40);assert.equal(geometryStyle(resized,reference).height,80);
 assert.throws(()=>resizeGeometry(percent,{width:40,height:20},reference),/aspect/);assert.throws(()=>geometryValue({width:0}));
});
test('anchor changes preserve rotated/scaled geometry, and resize can pin any chosen anchor',()=>{
 const original=geometryValue({x:80,y:70,width:100,height:40,rotation:90,scaleX:2,scaleY:.5});const moved=changeGeometryAnchor(original,{x:50,y:20},reference);
 for(const anchor of [{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}]){const a=geometryPointAtFraction(original,anchor,reference),b=geometryPointAtFraction(moved,anchor,reference);assert(Math.abs(a.x-b.x)<1e-9&&Math.abs(a.y-b.y)<1e-9);}
 const resized=resizeGeometry(original,{width:200,lockAspect:true,fixedFraction:{x:1,y:1}},reference);const a=geometryPointAtFraction(resized,{x:1,y:1},reference),b=geometryPointAtFraction(original,{x:1,y:1},reference);assert(Math.abs(a.x-b.x)<1e-9&&Math.abs(a.y-b.y)<1e-9);
});
test('geometry anchors remain local pixels across unit changes and resizing',()=>{
 const original=geometryValue({x:100,y:50,width:80,height:40,anchorX:40,anchorY:20});
 const percent=convertGeometryUnit(original,'composition-percent',reference);
 assert.equal(percent.anchorX,40);assert.equal(percent.anchorY,20);assert.equal(geometryStyle(percent,reference).transformOrigin,'40px 20px');assert.equal(geometryStyle(percent,reference).left,100);
 const next=resizeGeometry(percent,{width:40},reference);assert.equal(next.anchorX,40);assert.equal(next.anchorY,20);assert.equal(next.x,percent.x);assert.equal(next.y,percent.y);
});
test('signed and zero scales preserve CSS geometry, anchor compensation and units',()=>{
 for(const scaleX of [-2,0,1e-12])for(const scaleY of [-.5,0,2]){
  const original=geometryValue({x:80,y:70,width:100,height:40,rotation:30,scaleX,scaleY});
  assert.match(geometryStyle(original,reference).transform,new RegExp('scale\\('));
  assert.deepEqual(convertGeometryUnit(convertGeometryUnit(original,'composition-percent',reference),'px',reference),original);
  const moved=changeGeometryAnchor(original,{x:50,y:20},reference);
  for(const corner of [{x:0,y:0},{x:1,y:1}]){
   const before=geometryPointAtFraction(original,corner,reference),after=geometryPointAtFraction(moved,corner,reference);
   assert(Math.abs(before.x-after.x)<1e-9&&Math.abs(before.y-after.y)<1e-9);
  }
 }
 for(const scaleX of [NaN,Infinity,-Infinity])assert.throws(()=>geometryValue({scaleX}));
});
test('anchors honor bounds, normalized origin and CSS scale/rotation/translation order',()=>{
 assert.deepEqual(pointAtFraction({x:10,y:20,width:100,height:40},{x:1,y:.5}),{x:110,y:40});
 const p=pointAtFraction({x:10,y:20,width:100,height:40},{x:1,y:.5},{transform:{x:5,y:7,scaleX:2,scaleY:1,rotation:90}});assert(Math.abs(p.x-65)<1e-10&&Math.abs(p.y-147)<1e-10);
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
test('path following composes tangent orientation, fixed rotation and offsets without state',()=>{
 const path={length:100,sample:p=>({x:p*100,y:p*50,angle:30})};
 assert.deepEqual(followPath(path,.5,{orientToPath:true,rotationOffset:15,offset:{x:5,y:-5}}),{x:55,y:20,rotation:45});
 assert.deepEqual(followPath(path,.5,{rotation:90,rotationOffset:10}),{x:50,y:25,rotation:100});
 assert.throws(()=>followPath(path,NaN));assert.throws(()=>followPath(path,.5,{rotationOffset:Infinity}));
 assert.throws(()=>createPathSampler('M0 0 L1 0'),/browser Runtime/);
});
test('mask coverage applies opacity before inversion and validates inputs',()=>{
 assert.equal(maskCoverage(.5,{opacity:.5}),.25);assert.equal(maskCoverage(.5,{opacity:.5,inverted:true}),.75);
 assert.equal(maskCoverage(0,{inverted:true}),1);assert.equal(maskCoverage(1,{inverted:true}),0);assert.equal(maskCoverage(2),1);assert.equal(maskCoverage(-1),0);
 for(const options of [{opacity:-1},{opacity:2},{opacity:NaN},{inverted:'yes'}])assert.throws(()=>maskCoverage(.5,options));assert.throws(()=>maskCoverage(Infinity));
});
