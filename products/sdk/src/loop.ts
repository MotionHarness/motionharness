import type { AnimationLoop } from "./authoring-types.js";
export function isAnimationLoop(value: unknown): value is AnimationLoop {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const loop = value as Record<string, unknown>;
  return Object.keys(loop).every(key => ["start", "end", "mode"].includes(key))
    && typeof loop.start === "number" && typeof loop.end === "number" && Number.isFinite(loop.start) && Number.isFinite(loop.end)
    && loop.end > loop.start && Number.isFinite(loop.end - loop.start) && (loop.mode === "repeat" || loop.mode === "ping-pong");
}
/** Preserve the first forward pass (including its endpoint), then repeat or
 * reverse the selected local-time interval. No wall clock or playback state. */
export function mapAnimationTime(time: number, loop?: AnimationLoop): number {
  if (!Number.isFinite(time) || loop !== undefined && !isAnimationLoop(loop)) throw new Error("Invalid animation time or loop range");
  if (!loop || time <= loop.end) return time;
  const duration = loop.end - loop.start;
  let cycles = (time - loop.start) / duration;
  if (!Number.isFinite(cycles) || !Number.isSafeInteger(Math.floor(cycles))) throw new Error("Loop time exceeds numerical precision");
  const rounded = Math.round(cycles);
  if (Math.abs(cycles - rounded) <= Number.EPSILON * 8 * Math.max(1, Math.abs(cycles))) cycles = rounded;
  const cycle = Math.floor(cycles), offset = (cycles - cycle) * duration;
  return loop.mode === "ping-pong" && cycle % 2 ? loop.end - offset : loop.start + offset;
}
