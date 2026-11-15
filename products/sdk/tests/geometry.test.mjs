import assert from 'node:assert/strict';import {test} from 'node:test';import {geometryValue,convertGeometryUnit,resizeGeometry,changeGeometryAnchor,geometryPointAtFraction,geometryStyle} from '../dist/geometry.js';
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
 assert.equal(percent.anchorX,40);assert.equal(percent.anchorY,20);
 assert.equal(geometryStyle(percent,reference).transformOrigin,'40px 20px');
 assert.equal(geometryStyle(percent,reference).left,100);
 const next=resizeGeometry(percent,{width:40},reference);
 assert.equal(next.anchorX,40);assert.equal(next.anchorY,20);
 assert.equal(next.x,percent.x);assert.equal(next.y,percent.y);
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
