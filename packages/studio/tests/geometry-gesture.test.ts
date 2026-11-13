import { expect, it } from "vitest";
import { geometryValue, geometryPointAtFraction } from "@motionharness/sdk/geometry";
import {
  moveGeometry,
  scaleGeometry,
  geometryPivotOffset,
} from "../src/studio/geometry-gesture.js";
it("converts pointer motion through rotated/scaled ancestors before percentage units", () => {
  const value = geometryValue({
    unit: "composition-percent",
    x: 10,
    y: 20,
    width: 20,
    height: 10,
  });
  const next = moveGeometry(
    value,
    { x: 40, y: 20 },
    { a: 0, b: -0.5, c: 0.5, d: 0 },
    { width: 1000, height: 500 },
  );
  expect(next.x).toBe(11);
  expect(next.y).toBe(16);
  expect(value.x).toBe(10);
});
it("resizes around the declared anchor and computes its screen offset under rotation", () => {
  const value = geometryValue({
    x: 20,
    y: 30,
    width: 100,
    height: 50,
    anchorX: 0,
    anchorY: 0,
    rotation: 90,
  });
  const reference = { width: 1000, height: 500 };
  const next = scaleGeometry(value, 2, reference);
  expect(next.width).toBe(200);
  expect(next.height).toBe(100);
  expect(geometryPointAtFraction(next, { x: 0, y: 0 }, reference)).toEqual(
    geometryPointAtFraction(value, { x: 0, y: 0 }, reference),
  );
  const offset = geometryPivotOffset(
    value,
    { a: 0.5, b: 0, c: 0, d: 0.5 },
    reference,
  );
  expect(offset.x).toBeCloseTo(50);
  expect(offset.y).toBeCloseTo(-100);
});
it("corner resize holds the opposite point under rotation, nonuniform scale and percentage units", async () => {
  const { resizeGeometryCorner } = await import(
    "../src/studio/geometry-gesture.js"
  );
  const reference = { width: 1000, height: 500 },
    value = geometryValue({
      unit: "composition-percent",
      x: 15,
      y: 20,
      width: 20,
      height: 10,
      rotation: 30,
      scaleX: 1.2,
      scaleY: 0.8,
      anchorX: 60,
      anchorY: 35,
    });
  const next = resizeGeometryCorner(
    value,
    { x: 40, y: 25 },
    { a: 0.5, b: 0, c: 0, d: 0.5 },
    { x: 0, y: 0 },
    reference,
  );
  const before = geometryPointAtFraction(value, { x: 1, y: 1 }, reference),
    after = geometryPointAtFraction(next, { x: 1, y: 1 }, reference);
  expect(after.x).toBeCloseTo(before.x);
  expect(after.y).toBeCloseTo(before.y);
  expect(next.unit).toBe("composition-percent");
  expect(next.width).toBeLessThan(value.width);
  const locked = resizeGeometryCorner(
    { ...value, aspectLocked: true },
    { x: 40, y: 25 },
    { a: 0.5, b: 0, c: 0, d: 0.5 },
    { x: 1, y: 1 },
    reference,
  );
  expect(locked.width / locked.height).toBeCloseTo(value.width / value.height);
});

it('only inverse-dependent gestures are blocked at a singular layer; singular ancestors block all',async()=>{
 const {inverseLinear,gestureDisabledReason,vector}=await import('../src/studio/canvas-geometry.js');
 const identity={a:1,b:0,c:0,d:1},singular={a:0,b:0,c:0,d:1};
 for(const mode of ['move','scale','rotate'] as const)expect(gestureDisabledReason(identity,singular,mode)).toBeUndefined();
 for(const mode of ['resize','anchor'] as const)expect(gestureDisabledReason(identity,singular,mode)).toMatch(/Layer.*parameter panel/);
 for(const mode of ['move','scale','rotate','resize','anchor'] as const)expect(gestureDisabledReason(singular,identity,mode)).toMatch(/Ancestor/);
 for(const scale of [-2,1e-12]){
  const matrix={a:scale,b:0,c:0,d:scale},inverse=inverseLinear(matrix);
  const screen=vector(matrix,10,20),p=vector(inverse,screen.x,screen.y);
  expect(p.x).toBeCloseTo(10);expect(p.y).toBeCloseTo(20);
  expect(gestureDisabledReason(identity,matrix,'resize')).toBeUndefined();
 }
 expect(()=>inverseLinear(singular)).toThrow(/singular/);
});
it('mirrored corner resize preserves the opposite point and zero scale fails before division',async()=>{
 const {resizeGeometryCorner}=await import('../src/studio/geometry-gesture.js');
 const reference={width:400,height:200},identity={a:1,b:0,c:0,d:1};
 const value=geometryValue({width:100,height:40,scaleX:-2,scaleY:.5,rotation:30});
 const next=resizeGeometryCorner(value,{x:10,y:10},identity,{x:1,y:1},reference);
 const before=geometryPointAtFraction(value,{x:0,y:0},reference),after=geometryPointAtFraction(next,{x:0,y:0},reference);
 expect(after.x).toBeCloseTo(before.x);expect(after.y).toBeCloseTo(before.y);
 expect(()=>resizeGeometryCorner({...value,scaleX:0},{x:10,y:10},identity,{x:1,y:1},reference)).toThrow(/singular/);
});
