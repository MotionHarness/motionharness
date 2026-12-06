import type { NumberSignal } from './follow.js';

/** Stateless motion in MotionHarness seconds. Options describe the complete curve at each
 * evaluation; changing them does not resume a hidden simulation. */
export interface MotionState { readonly value: number; readonly velocity: number }
export interface SpringOptions { from?: number; to?: number; velocity?: number; stiffness?: number; damping?: number; mass?: number }
export interface InertiaOptions { from?: number; velocity?: number; friction?: number }
export interface OscillationOptions { amplitude?: number; frequency?: number; phaseCycles?: number; offset?: number }
export interface NoiseOptions { amplitude?: number; frequency?: number; seed?: string | number; offset?: number }
function finite(...values: number[]) { if (!values.every(Number.isFinite)) throw new Error('Motion inputs must be finite'); }
function result(value: number, velocity: number): MotionState { finite(value, velocity); return { value, velocity }; }
/** Solve m*x'' + damping*x' + stiffness*(x-to)=0, including initial velocity. */
export function springState(time: number, options: SpringOptions = {}): MotionState {
  const { from = 0, to = 1, velocity = 0, stiffness = 100, damping = 10, mass = 1 } = options;
  finite(time, from, to, velocity, stiffness, damping, mass);
  if (stiffness <= 0 || mass <= 0 || damping < 0) throw new Error('Spring requires positive stiffness/mass and nonnegative damping');
  if (time <= 0) return result(from, velocity);
  const y = from - to, a = damping / (2 * mass), omega2 = stiffness / mass, delta = omega2 - a * a;
  finite(y, a, omega2, delta);
  if (Math.abs(delta) <= Number.EPSILON * 32 * Math.max(omega2, a * a)) {
    const b = velocity + a * y, decay = Math.exp(-a * time);
    return result(to + decay * (y + b * time), decay * (velocity - a * b * time));
  }
  if (delta > 0) {
    const w = Math.sqrt(delta), angle = w * time, decay = Math.exp(-a * time);
    const sine = Math.sin(angle), cosine = Math.cos(angle);
    const sinc = Math.abs(angle) < 1e-4 ? 1 - angle * angle / 6 + angle ** 4 / 120 : sine / angle;
    const b = velocity + a * y, sinOverW = time * sinc;
    return result(to + decay * (y * cosine + b * sinOverW), decay * (velocity * cosine - a * b * sinOverW - y * w * sine));
  }
  const d = Math.sqrt(-delta), fast = -(a + d), slow = -omega2 / (a + d);
  const eSlow = Math.exp(slow * time), eFast = Math.exp(fast * time);
  const g = eSlow * -Math.expm1(-2 * d * time) / (2 * d), b = velocity - slow * y;
  return result(to + y * eSlow + b * g, slow * y * eSlow + b * (eFast + slow * g));
}
export function spring(time: number, options: SpringOptions = {}): number { return springState(time, options).value; }
export function inertiaState(time: number, options: InertiaOptions = {}): MotionState {
  const { from = 0, velocity = 1, friction = 5 } = options; finite(time, from, velocity, friction);
  if (friction < 0) throw new Error('Inertia friction must be nonnegative');
  const t = Math.max(0, time);
  if (!friction) return result(from + velocity * t, velocity);
  return result(from + velocity * -Math.expm1(-friction * t) / friction, velocity * Math.exp(-friction * t));
}
export function inertia(time: number, options: InertiaOptions = {}): number { return inertiaState(time, options).value; }
/** frequency is cycles/second; phaseCycles is measured in cycles. */
export function oscillate(time: number, options: OscillationOptions = {}): number {
  const { amplitude = 1, frequency = 1, phaseCycles = 0, offset = 0 } = options; finite(time, amplitude, frequency, phaseCycles, offset);
  if (frequency < 0) throw new Error('Oscillation frequency must be nonnegative');
  const cycles = frequency ? time % (1 / frequency) * frequency : 0;
  const value = offset + amplitude * Math.sin(2 * Math.PI * (cycles + phaseCycles % 1)); finite(value); return value;
}
function noiseSample(seed: string | number, index: number): number {
  const key = `${seed}:${index}`; let state = 2166136261;
  for (let i = 0; i < key.length; i++) state = Math.imul(state ^ key.charCodeAt(i), 16777619);
  state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
  return (state >>> 0) / 4294967296 * 2 - 1;
}
/** Seeded 1D smooth value noise; independent of evaluation order and FPS. */
export function noise(time: number, options: NoiseOptions = {}): number {
  const { amplitude = 1, frequency = 1, seed = 0, offset = 0 } = options; finite(time, amplitude, frequency, offset);
  if (frequency < 0 || typeof seed !== 'string' && (typeof seed !== 'number' || !Number.isFinite(seed))) throw new Error('Noise requires a finite/string seed and nonnegative frequency');
  const position = time * frequency, left = Math.floor(position);
  if (!Number.isSafeInteger(left) || !Number.isSafeInteger(left + 1)) throw new Error('Noise time exceeds numerical precision');
  const f = position - left, blend = f * f * (3 - 2 * f), a = noiseSample(seed, left), b = noiseSample(seed, left + 1);
  const value = offset + amplitude * (a + (b - a) * blend); finite(value); return value;
}

export interface MotionSamplingOptions {
  /** Local seconds at which the response starts; earlier times are at rest. */
  start?: number;
  /** Sampling interval in seconds, independent of preview/export FPS. */
  step?: number;
}
export interface DampedFollowOptions extends MotionSamplingOptions {
  /** Response rate in inverse seconds; zero retains the initial value. */
  damping?: number;
  /** Initial value. Defaults to the source at start. */
  from?: number;
}
export interface SpringFollowOptions extends MotionSamplingOptions, Omit<SpringOptions, 'to'> {}
function motionSampling(time: number, source: NumberSignal, options: MotionSamplingOptions) {
  const { start = 0, step = 1 / 60 } = options;
  finite(time, start, step);
  if (typeof source !== 'function' || step <= 0) throw new Error('Motion sampling requires a numeric signal and a positive time step');
  return { start, step };
}
function sample(source: NumberSignal, time: number): number {
  const value = source(time);
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Motion source must produce a finite number');
  return value;
}
/** Backward finite difference, in source units/second. Never reads before start. */
export function sampleVelocity(time: number, source: NumberSignal, options: MotionSamplingOptions = {}): number {
  const { start, step } = motionSampling(time, source, options);
  if (time <= start) return 0;
  const previous = Math.max(start, time - step), elapsed = time - previous;
  if (elapsed <= 0) throw new Error('Motion sampling exceeds time precision');
  const velocity = (sample(source, time) - sample(source, previous)) / elapsed;
  finite(velocity); return velocity;
}
/** First-order response y' = damping * (source - y), with a fixed sampling grid.
 * Reconstructs from start on every call: no playback memory or wall-clock delta.
 * Each interval holds its endpoint source value; the last partial interval is
 * evaluated independently, so seek order and output FPS cannot change the curve. */
export function dampedFollow(time: number, source: NumberSignal, options: DampedFollowOptions = {}): number {
  const { start, step } = motionSampling(time, source, options), damping = options.damping ?? 20;
  let value = options.from ?? sample(source, start);
  finite(damping, value);
  if (damping < 0) throw new Error('Damped following requires nonnegative damping');
  if (time <= start || damping === 0) return value;
  const steps = Math.floor((time - start) / step);
  if (!Number.isSafeInteger(steps) || start + step <= start) throw new Error('Motion sampling exceeds time precision');
  const response = -Math.expm1(-damping * step);
  for (let index = 1; index <= steps; index++) value += (sample(source, start + index * step) - value) * response;
  const remaining = time - (start + steps * step);
  if (remaining > 0) value += (sample(source, time) - value) * -Math.expm1(-damping * remaining);
  finite(value); return value;
}

/** Follow a changing target with a damped spring, retaining position and velocity.
 * Each fixed interval holds the target at its start and uses the analytic spring
 * solution. A partial interval uses that same target, so both position and
 * velocity stay continuous at grid boundaries and independent of playback FPS.
 * State is reconstructed from local start; arbitrary seeks never resume a run. */
export function springFollowState(time: number, source: NumberSignal, options: SpringFollowOptions = {}): MotionState {
  const { start, step } = motionSampling(time, source, options);
  const { stiffness = 100, damping = 10, mass = 1 } = options;
  let state = springState(0, { from: options.from ?? sample(source, start), velocity: options.velocity ?? 0, stiffness, damping, mass });
  if (time <= start) return state;
  const steps = Math.floor((time - start) / step);
  if (!Number.isSafeInteger(steps) || start + step <= start) throw new Error('Motion sampling exceeds time precision');
  const advance = (elapsed: number, target: number) => {
    if (state.value === target && state.velocity === 0) return;
    state = springState(elapsed, { from: state.value, velocity: state.velocity, to: target, stiffness, damping, mass });
  };
  for (let index = 0; index < steps; index++) {
    advance(step, sample(source, start + index * step));
  }
  const remaining = time - (start + steps * step);
  if (remaining > 0) advance(remaining, sample(source, start + steps * step));
  return state;
}
export function springFollow(time: number, source: NumberSignal, options: SpringFollowOptions = {}): number {
  return springFollowState(time, source, options).value;
}
