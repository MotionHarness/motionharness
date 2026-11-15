import { interpolateColor } from "@motionharness/sdk/values";
import { evaluateEasing } from "@motionharness/sdk/easing";
import type { ParameterEasing } from "@motionharness/sdk";
type AnimatedValue = string | number | boolean | number[];
type Keyframe = { time: number; value: AnimatedValue; easing?: ParameterEasing };
function interpolateHexColor(left:string,right:string,amount:number){
  try{return interpolateColor(left,right,amount);}catch{return null;}
}

function interpolateValue(left: AnimatedValue, right: AnimatedValue, amount: number): AnimatedValue {
  if (typeof left === "number" && typeof right === "number") return left + (right - left) * amount;
  if (typeof left === "string" && typeof right === "string") return interpolateHexColor(left, right, amount) ?? (amount >= 1 ? right : left);
  if (Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((entry): entry is number => typeof entry === "number") && right.every((entry): entry is number => typeof entry === "number")) return left.map((value, index) => value + (right[index] - value) * amount);
  return amount >= 1 ? right : left;
}

export function evaluateKeyframes(keyframes: Keyframe[], time: number): AnimatedValue {
  if (!keyframes.length) throw new Error("Cannot evaluate an empty keyframe list");
  if (time < keyframes[0].time) return structuredClone(keyframes[0].value);
  const last = keyframes.at(-1)!;
  if (time >= last.time) return structuredClone(last.value);
  const rightIndex = keyframes.findIndex((frame) => frame.time > time);
  const left = keyframes[rightIndex - 1], right = keyframes[rightIndex];
  const amount = evaluateEasing(left.easing ?? "linear", (time - left.time) / Math.max(Number.EPSILON, right.time - left.time));
  return interpolateValue(left.value, right.value, amount);
}

