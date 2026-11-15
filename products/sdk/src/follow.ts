export type NumberSignal = (time: number) => number;
/** Sample a shared deterministic signal at delayed local MotionHarness seconds. */
export function followNumber(time: number, source: NumberSignal, options: { delay?: number; offset?: number } = {}): number {
  const { delay = 0, offset = 0 } = options;
  if (![time,delay,offset].every(Number.isFinite) || delay < 0 || typeof source !== 'function') throw new Error('Follow requires a numeric time signal, nonnegative delay and finite offset');
  const value = source(Math.max(0,time-delay));
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isFinite(value+offset)) throw new Error('Follow signal must produce a finite number');
  return value+offset;
}
