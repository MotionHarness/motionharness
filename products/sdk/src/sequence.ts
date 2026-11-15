import type { ParameterEasing } from './authoring-types.js';
import { evaluateEasing, isParameterEasing } from './easing.js';
export interface SequenceTiming { duration: number; spacing?: 'fixed' | 'fit'; stagger?: number; easing?: ParameterEasing }
export function validateSequenceTiming(timing: SequenceTiming): void {
  if (!timing || !Number.isFinite(timing.duration) || timing.duration <= 0 || !Number.isFinite(timing.stagger ?? 0) || (timing.stagger ?? 0) < 0 || !isParameterEasing(timing.easing ?? 'linear') || timing.spacing !== undefined && !['fixed','fit'].includes(timing.spacing)) throw new Error('Invalid sequence timing');
}
/** Fixed spacing preserves item duration and stagger, extending total duration.
 * Fit spacing uses duration as the total and requires a positive item window. */
export function sequenceItemProgress(progress: number, index: number, count: number, timing: SequenceTiming): number {
  validateSequenceTiming(timing);
  if (!Number.isFinite(progress) || !Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(index) || index < 0 || index >= count) throw new Error('Invalid sequence progress or item index');
  const stagger = timing.stagger ?? 0, spread = stagger * (count - 1);
  const fit = timing.spacing === 'fit', total = fit ? timing.duration : timing.duration + spread;
  const duration = fit ? timing.duration - spread : timing.duration;
  if (!Number.isFinite(total) || duration <= 0) throw new Error('Sequence fit spacing leaves no item duration; reduce stagger or increase duration');
  const local = (progress * total - stagger * index) / duration;
  if(local<0)return 0;if(local>=1)return 1;
  return evaluateEasing(timing.easing ?? 'linear',local);
}
