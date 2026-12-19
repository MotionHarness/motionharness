import { evaluateEasing } from './easing.js';
import type { ParameterEasing } from './authoring-types.js';

export interface TimeRemapKeyframe {
  readonly id: string;
  readonly time: number;
  readonly value: number;
  readonly easing: ParameterEasing;
  readonly curveSlice?: TimeRemapCurveSlice;
}
export interface TimeRemap { readonly keyframes: readonly TimeRemapKeyframe[] }
export interface TimeRemapCurveSlice {
  readonly easing: ParameterEasing;
  readonly from: number;
  readonly to: number;
  readonly scale: number;
}
export type TimeRemapRetimeAction =
  | { readonly operation: 'ensure' | 'reset' }
  | { readonly operation: 'freeze'; readonly time: number; readonly duration: number; readonly timeSpace?: 'project' | 'local' }
  | { readonly operation: 'reverse' | 'replay'; readonly keyframeId?: string }
  | { readonly operation: 'align' | 'roll'; readonly time: number; readonly keyframeId: string; readonly timeSpace?: 'project' | 'local' }
  | { readonly operation: 'transition'; readonly keyframeId: string; readonly duration: number }
  | { readonly operation: 'range-speed'; readonly time: number; readonly end: number; readonly percent: number; readonly timeSpace?: 'project' | 'local' }
  | { readonly operation: 'add'; readonly time: number; readonly timeSpace?: 'project' | 'local' }
  | ({ readonly operation: 'move'; readonly time: number; readonly timeSpace?: 'project' | 'local' } & (
      { readonly keyframeId: string; readonly boundary?: never } |
      { readonly keyframeId?: never; readonly boundary: 'start' | 'end' }
    ))
  | { readonly operation: 'remove'; readonly keyframeId: string }
  | { readonly operation: 'speed'; readonly keyframeId?: string; readonly percent: number }
  | { readonly operation: 'easing'; readonly keyframeId?: string; readonly easing: ParameterEasing };

export function evaluateTimeRemapSegment(left: TimeRemapKeyframe, right: TimeRemapKeyframe, progress: number): number {
  const slice = left.curveSlice;
  if (!slice) return left.value + (right.value - left.value) * evaluateEasing(left.easing, progress);
  const a = slice.from === 0 ? 0 : evaluateEasing(slice.easing, slice.from);
  const b = slice.to === 1 ? 1 : evaluateEasing(slice.easing, slice.to);
  const original = evaluateEasing(slice.easing, slice.from + (slice.to - slice.from) * progress);
  return left.value + (right.value - left.value) * progress + slice.scale * (original - a - (b - a) * progress);
}

export function evaluateTimeRemap(time: number, remap?: TimeRemap): number {
  if (!Number.isFinite(time)) throw new Error('Time must be finite');
  if (!remap) return time;
  const keys = remap.keyframes;
  if (!keys.length) throw new Error('Time remapping requires a keyframe');
  if (time < keys[0].time) return keys[0].value;
  const last = keys[keys.length - 1];
  if (time >= last.time) return last.value;
  let low = 1, high = keys.length - 1;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (keys[middle].time > time) high = middle;
    else low = middle + 1;
  }
  const left = keys[low - 1], right = keys[low];
  const value = evaluateTimeRemapSegment(left, right, (time - left.time) / Math.max(Number.EPSILON,right.time - left.time));
  if (!Number.isFinite(value)) throw new Error('Remapped time exceeds numerical range');
  return value;
}
