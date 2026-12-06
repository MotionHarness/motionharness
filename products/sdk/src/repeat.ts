import type { TransformValue } from './authoring-types.js';
import { isTransformValue } from './authoring-values.js';

export interface RepeatTransformOptions {
  from?: Partial<TransformValue>;
  /** Per-item position/angle increments and scale multipliers (default 1). */
  step?: Partial<TransformValue>;
}
/** Use the current list index, with stable instance IDs as React keys.
 * This is arithmetic over parameters, not a new persistent object type. */
export function repeatTransform(index: number, options: RepeatTransformOptions = {}): TransformValue {
  if (!Number.isSafeInteger(index) || index < 0) throw new Error('Repeat index must be a nonnegative safe integer');
  const identity = { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 };
  const from = { ...identity, ...options.from }, step = { ...identity, ...options.step };
  if (!isTransformValue(from) || !isTransformValue(step)) throw new Error('Invalid repeated transform inputs');
  const value = {
    x: from.x + index * step.x, y: from.y + index * step.y,
    rotation: from.rotation + index * step.rotation,
    scaleX: from.scaleX * step.scaleX ** index, scaleY: from.scaleY * step.scaleY ** index,
  };
  if (!isTransformValue(value)) throw new Error('Repeated transform exceeds numerical range');
  return value;
}
