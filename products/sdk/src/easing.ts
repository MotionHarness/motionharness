import type { CubicBezierEasing, ParameterEasing } from "./authoring-types.js";
export const NAMED_EASINGS = Object.freeze(["linear", "ease", "quad-in", "quad-out", "ease-in", "ease-out", "ease-in-out", "smooth", "sine-in-out", "power2-in-out", "power4-out", "power4-in-out", "expo-in-out", "step-start", "step-end"] as const);
export function isParameterEasing(value: unknown): value is ParameterEasing {
  if (typeof value === "string") return (NAMED_EASINGS as readonly string[]).includes(value);
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const curve = value as Record<string, unknown>;
  return curve.type === "cubic-bezier" && Object.keys(curve).every(key => ["type", "x1", "y1", "x2", "y2"].includes(key))
    && ["x1", "y1", "x2", "y2"].every(key => typeof curve[key] === "number" && Number.isFinite(curve[key]))
    && (curve.x1 as number) >= 0 && (curve.x1 as number) <= 1 && (curve.x2 as number) >= 0 && (curve.x2 as number) <= 1;
}
/** Create a CSS cubic-bezier easing configuration. Evaluate it with
 * evaluateEasing(curve, progress), where progress is the normalized input.
 * @example const curve = cubicBezier(.22, 1, .36, 1);
 * const eased = evaluateEasing(curve, progress);
 */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): CubicBezierEasing {
  const curve = { type: "cubic-bezier" as const, x1, y1, x2, y2 };
  if (!isParameterEasing(curve)) throw new Error("Bezier controls require x in [0, 1] and finite y values");
  return Object.freeze(curve);
}
const sample = (a: number, b: number, t: number) => ((1 - 3 * b + 3 * a) * t + (3 * b - 6 * a)) * t * t + 3 * a * t;
const slope = (a: number, b: number, t: number) => 3 * (1 - 3 * b + 3 * a) * t * t + 2 * (3 * b - 6 * a) * t + 3 * a;

/** Deterministic CSS cubic-bezier solver with Newton iterations and bisection fallback. */
function applyCubicBezier(easing: CubicBezierEasing, value: number) {
  if(value<0){const slope=easing.x1>0?easing.y1/easing.x1:easing.x2>0?easing.y2/easing.x2:0;return slope===0?0:value*slope;}
  if(value>1){const slope=easing.x2<1?(1-easing.y2)/(1-easing.x2):easing.x1<1?(1-easing.y1)/(1-easing.x1):0;return 1+(value-1)*slope;}
  const x = value;
  if (x === 0 || x === 1) return x;
  let t = x;
  for (let index = 0; index < 8; index++) {
    const delta = sample(easing.x1, easing.x2, t) - x;
    const derivative = slope(easing.x1, easing.x2, t);
    if (Math.abs(delta) < 1e-7) return sample(easing.y1, easing.y2, t);
    if (Math.abs(derivative) < 1e-7) break;
    const next = t - delta / derivative;
    if (next < 0 || next > 1) break;
    t = next;
  }
  let lower = 0, upper = 1;
  t = x;
  for (let index = 0; index < 24; index++) {
    const current = sample(easing.x1, easing.x2, t);
    if (Math.abs(current - x) < 1e-7) break;
    if (current < x) lower = t;
    else upper = t;
    t = (lower + upper) / 2;
  }
  return sample(easing.y1, easing.y2, t);
}

/** Apply a named easing or cubicBezier configuration to normalized progress.
 * @example evaluateEasing(cubicBezier(.22, 1, .36, 1), .5)
 */
export function evaluateEasing(easing: ParameterEasing, progress: number): number {
  if (!isParameterEasing(easing) || !Number.isFinite(progress)) throw new Error("Invalid easing or progress");
  if (typeof easing !== "string") return applyCubicBezier(easing, progress);
  const t = Math.max(0, Math.min(1, progress));
  if (easing === "linear") return progress;
  if (easing === "quad-in") return t * t;
  if (easing === "ease") return applyCubicBezier(cubicBezier(.25,.1,.25,1),progress);
  if (easing === "ease-in") return applyCubicBezier(cubicBezier(.42,0,1,1),progress);
  if (easing === "quad-out") return 1 - (1 - t) * (1 - t);
  if (easing === "ease-out") return applyCubicBezier(cubicBezier(0,0,.58,1),progress);
  if (easing === "ease-in-out") return applyCubicBezier(cubicBezier(.42,0,.58,1),progress);
  if (easing === 'step-start' || easing === 'step-end') {
    let step=Math.floor(progress)+(easing==='step-start'?1:0);
    if(progress>=0)step=Math.max(0,step);if(progress<=1)step=Math.min(1,step);return step;
  }
  if (easing === "sine-in-out") return -(Math.cos(Math.PI * t) - 1) / 2;
  if (easing === "power2-in-out") return t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  if (easing === "power4-out") return 1 - Math.pow(1 - t, 4);
  if (easing === "power4-in-out") return t < .5 ? 8 * Math.pow(t, 4) : 1 - Math.pow(-2 * t + 2, 4) / 2;
  if (easing === "expo-in-out") {
    if (t === 0 || t === 1) return t;
    return t < .5 ? Math.pow(2, 20 * t - 10) / 2 : (2 - Math.pow(2, -20 * t + 10)) / 2;
  }
  if (easing === "smooth") return t * t * (3 - 2 * t);
  const unreachable: never = easing;
  throw new Error(`Unsupported easing: ${unreachable}`);
}
