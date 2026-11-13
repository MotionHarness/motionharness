import type { CompositionSchema } from "./authoring-types.js";
/** Studio-owned output camera. It is created lazily and never becomes a prop
 * or source-code requirement for an authored React component. */
export const CAMERA_COMPONENT_ID = "mh.camera";
export interface CameraValue {
  zoom: number;
  x: number;
  y: number;
  rotation: number;
}
export const CAMERA_DEFAULTS: Readonly<CameraValue> = Object.freeze({
  zoom: 1,
  x: 0,
  y: 0,
  rotation: 0,
});
export function cameraContract(): CompositionSchema["components"][string] {
  return {
    parameters: {
      zoom: {
        kind: "number",
        label: "推拉 / 焦距",
        default: 1,
        min: 0.01,
        step: 0.01,
        animatable: true,
      },
      x: {
        kind: "number",
        label: "水平摇移",
        default: 0,
        step: 1,
        animatable: true,
      },
      y: {
        kind: "number",
        label: "垂直摇移",
        default: 0,
        step: 1,
        animatable: true,
      },
      rotation: {
        kind: "number",
        label: "倾角",
        default: 0,
        step: 0.1,
        animatable: true,
      },
    },
  };
}
