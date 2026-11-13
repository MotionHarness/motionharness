import { viewportParent } from '@motionharness/core/composition-surface';
import type { TransformOffset } from '@motionharness/sdk/basic-properties';
export interface LinearMatrix { a: number; b: number; c: number; d: number }
export class Canvas3DTransformError extends Error {
  constructor() { super('Canvas gestures do not support perspective or 3D ancestors'); }
}
/** Read the offset of the displayed complete frame, not a later requested time. */
export function layerTransformOffset(element: HTMLElement): TransformOffset {
 const raw=element.getAttribute('data-mh-transform-offset');
 return raw?JSON.parse(raw) as TransformOffset:{};
}
/** Normalize before inversion so small, nonzero CSS scales remain editable. */
export function inverseLinear(matrix: LinearMatrix): LinearMatrix {
  const scale = Math.max(...[matrix.a, matrix.b, matrix.c, matrix.d].map(Math.abs));
  if (!Number.isFinite(scale) || scale === 0) throw new Error("Transform is singular; edit scale numerically or reset it in the parameter panel");
  const a = matrix.a / scale, b = matrix.b / scale, c = matrix.c / scale, d = matrix.d / scale;
  const determinant = a * d - b * c;
  if (determinant === 0) throw new Error("Transform is singular; edit scale numerically or reset it in the parameter panel");
  const inverse = { a: (d / determinant) / scale, b: (-b / determinant) / scale, c: (-c / determinant) / scale, d: (a / determinant) / scale };
  if (!Object.values(inverse).every(Number.isFinite)) throw new Error("Transform inverse exceeds numerical range; edit scale in the parameter panel");
  return inverse;
}
export type CanvasGestureKind = "move" | "scale" | "rotate" | "resize" | "anchor";
/** Only resize and anchor dragging require the layer's own inverse. */
export function gestureDisabledReason(parent: LinearMatrix, own: LinearMatrix, kind: CanvasGestureKind): string | undefined {
  try { inverseLinear(parent); } catch { return "Ancestor transform cannot be inverted. Edit or reset the ancestor scale in the parameter panel."; }
  if (kind === "resize" || kind === "anchor") {
    try { inverseLinear(own); } catch { return "Layer transform cannot be inverted. Edit or reset its scale in the parameter panel; position and rotation remain editable."; }
  }
}
export function vector(matrix: LinearMatrix, x: number, y: number) {
  return { x: matrix.a * x + matrix.c * y, y: matrix.b * x + matrix.d * y };
}
/** Translation deltas are expressed in the parent's CSS space, independently
 * of the Layer's own rotation/scale. Unsupported geometry never gets guessed. */
export function parentLinear(element: HTMLElement): LinearMatrix {
  let matrix = new DOMMatrixReadOnly();
  for (let parent = viewportParent(element); parent; parent = viewportParent(parent)) {
    const style = getComputedStyle(parent);
    if (style.perspective !== "none") throw new Canvas3DTransformError();
    if ([style.rotate, style.scale, style.translate].some(value => value && value !== "none")) throw new Error("Canvas gestures require 2D matrix transforms on ancestors; edit this parameter in the panel instead");
    const transform = new DOMMatrixReadOnly(style.transform === "none" ? undefined : style.transform);
    if (!transform.is2D) throw new Canvas3DTransformError();
    const zoom = style.zoom === "normal" ? 1 : Number(style.zoom);
    if (!Number.isFinite(zoom) || zoom <= 0) throw new Error("Unsupported ancestor zoom");
    matrix = transform.scale(zoom).multiply(matrix);
  }
  return matrix;
}
export function parentInverse(element: HTMLElement): LinearMatrix {
  const parent = parentLinear(element);
  const reason = gestureDisabledReason(parent, parent, "move");
  if (reason) throw new Error(reason);
  return inverseLinear(parent);
}
export function assertLayerGeometry(element: HTMLElement, expected: { x: number; y: number; rotation: number; scaleX: number; scaleY: number; skew?: number }) {
  const style = getComputedStyle(element);
  if ([style.rotate, style.scale, style.translate].some(value => value && value !== "none")) throw new Error("Layer uses an additional CSS transform; edit its parameter in the panel instead");
  const actual = new DOMMatrixReadOnly(style.transform === "none" ? undefined : style.transform);
  const declared = new DOMMatrixReadOnly().translate(expected.x, expected.y).rotate(expected.rotation).skewX(expected.skew ?? 0).scale(expected.scaleX, expected.scaleY);
  if (!actual.is2D || (["a", "b", "c", "d", "e", "f"] as const).some(key => Math.abs(actual[key] - declared[key]) > 1e-4 * Math.max(1, Math.abs(declared[key])))) throw new Error("Layer CSS overrides its declared transform; canvas editing is unavailable");
}

/** offsetWidth rounds fractional CSS sizes; use the border box for accurate anchor compensation. */
export function layoutSize(element:HTMLElement){
 const style=getComputedStyle(element),box=(axis:'width'|'height')=>{
  const base=Number.parseFloat(style[axis]);if(!Number.isFinite(base))return axis==='width'?element.offsetWidth:element.offsetHeight;
  if(style.boxSizing==='border-box')return base;
  const sides=axis==='width'?['Left','Right']:['Top','Bottom'];
  return base+sides.reduce((sum,side)=>sum+(Number.parseFloat(style.getPropertyValue(`padding-${side.toLowerCase()}`))||0)+(Number.parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`))||0),0);
 };
 return {width:box('width'),height:box('height')};
}
