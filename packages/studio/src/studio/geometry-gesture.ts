import {
  convertGeometryUnit,
  resizeGeometry,
  type GeometryValue,
  type GeometryReference,
} from "@motionharness/sdk/geometry";
import { inverseLinear, vector, type LinearMatrix } from "./canvas-geometry.js";
/** Pointer deltas arrive in screen CSS pixels; convert through the parent's
 * affine transform before converting composition percentages. */
export function moveGeometry(
  value: GeometryValue,
  screenDelta: { x: number; y: number },
  parentInverse: LinearMatrix,
  reference: GeometryReference,
): GeometryValue {
  const delta = vector(parentInverse, screenDelta.x, screenDelta.y),
    px = convertGeometryUnit(value, "px", reference);
  return convertGeometryUnit(
    { ...px, x: px.x + delta.x, y: px.y + delta.y },
    value.unit,
    reference,
  );
}
export function scaleGeometry(
  value: GeometryValue,
  factor: number,
  reference: GeometryReference,
): GeometryValue {
  const ratio = Math.max(0.01, Math.min(100, factor));
  return resizeGeometry(
    value,
    {
      width: value.width * ratio,
      height: value.height * ratio,
      lockAspect: true,
    },
    reference,
  );
}
export function geometryPivotOffset(
  value: GeometryValue,
  parentInverse: LinearMatrix,
  reference: GeometryReference,
) {
  const px = convertGeometryUnit(value, "px", reference),
    angle = (value.rotation * Math.PI) / 180;
  const x = (value.anchorX - px.width / 2) * value.scaleX,
    y = (value.anchorY - px.height / 2) * value.scaleY;
  return vector(
    inverseLinear(parentInverse),
    x * Math.cos(angle) - y * Math.sin(angle),
    x * Math.sin(angle) + y * Math.cos(angle),
  );
}
/** Resize a corner while keeping its opposite corner stationary. */
export function resizeGeometryCorner(
  value: GeometryValue,
  screenDelta: { x: number; y: number },
  parentInverse: LinearMatrix,
  corner: { x: 0 | 1; y: 0 | 1 },
  reference: GeometryReference,
): GeometryValue {
  if (value.scaleX === 0 || value.scaleY === 0) throw new Error("Layer transform is singular; edit scale numerically or reset it before resizing");
  const parent = vector(parentInverse, screenDelta.x, screenDelta.y),
    angle = (value.rotation * Math.PI) / 180;
  const dx =
    (parent.x * Math.cos(angle) + parent.y * Math.sin(angle)) / value.scaleX;
  const dy =
    (-parent.x * Math.sin(angle) + parent.y * Math.cos(angle)) / value.scaleY;
  const px = convertGeometryUnit(value, "px", reference),
    width = Math.max(0.01, px.width + dx * (corner.x ? 1 : -1)),
    height = Math.max(0.01, px.height + dy * (corner.y ? 1 : -1));
  const dimensions = value.aspectLocked
    ? Math.abs(width / px.width - 1) >= Math.abs(height / px.height - 1)
      ? { width }
      : { height }
    : { width, height };
  return convertGeometryUnit(
    resizeGeometry(
      px,
      { ...dimensions, fixedFraction: { x: 1 - corner.x, y: 1 - corner.y } },
      reference,
    ),
    value.unit,
    reference,
  );
}
