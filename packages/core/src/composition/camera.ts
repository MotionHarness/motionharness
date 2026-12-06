import type { CameraValue,CompositionSchema } from "@motionharness/sdk";
import type { CSSProperties } from "react";
import {
evaluateInstanceValues,
instanceLocalTime,
type CompositionDocument
} from "./document.js";
import { kernelEdit } from './edit-kernel.js';
export function evaluateCompositionCamera(
  document: CompositionDocument,
  schema: CompositionSchema,
  time: number,
): CameraValue {
  return document.cameraInstanceId
    ? (evaluateInstanceValues(
        document.instances[document.cameraInstanceId],
        schema,
        instanceLocalTime(document,schema,document.cameraInstanceId,time),
      ) as unknown as CameraValue)
    : { zoom: 1, x: 0, y: 0, rotation: 0 };
}
export function editCompositionCamera(
  document: CompositionDocument,
  schema: CompositionSchema,
  request: {
    operation: "add" | "remove" | "set" | "keyframe" | "reset";
    parameter?: keyof CameraValue;
    value?: number;
    time?: number;
    expectedRevision: number;
  },
): CompositionDocument {
  return kernelEdit("camera", document, schema, request);
}

export function cameraStyle(value: CameraValue): CSSProperties {
  if (
    ![value.zoom, value.x, value.y, value.rotation].every(Number.isFinite) ||
    value.zoom < 0.01
  )
    throw new Error("Invalid output camera");
  return {
    transformOrigin: "50% 50%",
    transform: `translate(${value.x}px, ${value.y}px) rotate(${value.rotation}deg) scale(${value.zoom})`,
  };
}
