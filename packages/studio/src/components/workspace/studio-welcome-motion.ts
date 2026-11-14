// The flat website entrance (5b7208c5): three bounces reveal the mark before the orange dot settles.
/** Ballistic motion is evaluated by time, independent of rendering frame rate. */
const LOGO_DURATION = 2;
export const WELCOME_DURATION = 2.82;
const BALL_X_OFFSET = 9;
const TRAVEL_DURATION = 1.85;
const PHYSICS_DURATION = 1.23;
const floor = 132.1, startY = -55, baseGravity = 1800, incomingVelocity = 600;
const firstHeight = 92.6;
const restitution = .94;
const baseLaunch = Math.sqrt(2 * baseGravity * firstHeight);
const baseDrop = (Math.sqrt(incomingVelocity ** 2 + 2 * baseGravity * (floor - startY)) - incomingVelocity) / baseGravity;
const baseDurations = [2 * baseLaunch / baseGravity, 2 * baseLaunch * restitution / baseGravity, baseLaunch * restitution ** 2 / baseGravity];
const timeScale = PHYSICS_DURATION / (baseDrop + baseDurations.reduce((a, b) => a + b, 0));
const gravity = baseGravity / timeScale ** 2;
const firstImpact = baseDrop * timeScale;
const launch = baseLaunch / timeScale;
const horizontalVelocity = (100.25 - 45.1) / (baseDurations[0] * timeScale);
const bounces = baseDurations.map((duration, i) => ({
  start: firstImpact + baseDurations.slice(0, i).reduce((a, b) => a + b, 0) * timeScale,
  duration: duration * timeScale,
  velocity: launch * restitution ** i,
}));
const clamp = (n: number) => Math.min(1, Math.max(0, n));
const smooth = (n: number) => { const p = clamp(n); return p * p * p * (p * (p * 6 - 15) + 10); };
function physicsFrame(time: number) {
  const t = Math.max(0, Math.min(time, PHYSICS_DURATION));
  if (t < firstImpact) return {
    x: 12 + (45.1 - 12) * t / firstImpact,
    y: startY + incomingVelocity / timeScale * t + .5 * gravity * t * t,
  };
  const bounce = bounces.find(b => t < b.start + b.duration) ?? bounces[2];
  const dt = t - bounce.start;
  return {
    x: 45.1 + horizontalVelocity * (t - firstImpact),
    y: floor - bounce.velocity * dt + .5 * gravity * dt * dt,
  };
}
function ballFrame(time: number) {
  if (time <= PHYSICS_DURATION) return physicsFrame(time);
  // At the third apex, alignment and logo shrink start together.
  const start = physicsFrame(PHYSICS_DURATION);
  const duration = TRAVEL_DURATION - PHYSICS_DURATION;
  const p = clamp((time - PHYSICS_DURATION) / duration), blend = smooth(p);
  const tangent = p * (1 - p) ** 2 * horizontalVelocity * duration;
  return { x: start.x + (240.8 - start.x) * (3 * p * p - 2 * p ** 3) + tangent, y: start.y + (48.5 - start.y) * blend };
}
/** Area-preserving contact deformation; evaluated from time, never integrated. */
function ballDeformation(time: number) {
  const knots = [-.025, 0, .05, .11, .18];
  const values = [0, -.27, 0, .12, 0];
  let logY = 0;
  for (let i = 0; i < bounces.length; i++) {
    const dt = time - bounces[i].start;
    if (dt <= knots[0] || dt >= knots[knots.length - 1]) continue;
    const segment = knots.findIndex((end, j) => j > 0 && dt <= end);
    const p = smooth((dt - knots[segment - 1]) / (knots[segment] - knots[segment - 1]));
    logY += (values[segment - 1] + (values[segment] - values[segment - 1]) * p) * restitution ** (2 * i);
  }
  const scaleY = Math.exp(logY);
  return { scaleX: 1 / scaleY, scaleY };
}

export function welcomeMarkFrame(time: number) {
  const t = Math.max(0, time), { x, y } = ballFrame(t);
  const settle = smooth((t - PHYSICS_DURATION) / (LOGO_DURATION - PHYSICS_DURATION));
  const strokeReveal = bounces.map(b => { const p = clamp((t - b.start) / (b.velocity / gravity * 1.12)); return .5 - .5 * Math.cos(Math.PI * p); });
  return {
    radius: 20 + (27.5 - 20) * settle,
    deformation: ballDeformation(t),
    // Visual translation only: leave the trajectory and its clock unchanged.
    offsetX: BALL_X_OFFSET * (1 - smooth((t - PHYSICS_DURATION) / (TRAVEL_DURATION - PHYSICS_DURATION))),
    x, y,
    strokeReveal,
    trails: smooth((t - 1.32) / .5),
  };
}

export function welcomeWordmarkFrame(time: number) {
  return {
    ink: (index: number) => smooth((time - .62 - index * .035) / .98),
    chinese: smooth((time - 1.84) / .2),
    lift: smooth((time - 2.09) / .34),
    slogan: smooth((time - 2.48) / (WELCOME_DURATION - 2.48)),
  };
}

// Grow a round reveal along each official path. A little overdraw at the end
// leaves the brand's original edges intact, including antialiasing.
const strokeGeometry = [
  { from: [45.1, 132.1], to: [82.2, 39.5], radius: 20.6 },
  { from: [100.7, 133.9], to: [129.8, 52.1], radius: 19.5 },
  { from: [151.9, 131.9], to: [184.8, 59.3], radius: 19.7 },
];
export function strokeRevealPath(index: number, progress: number) {
  const s = strokeGeometry[index], p = clamp(progress), r = s.radius + smooth(p) * 1.2;
  const dx = s.to[0] - s.from[0], dy = s.to[1] - s.from[1], length = Math.hypot(dx, dy);
  const ux = dx / length, uy = dy / length, end = length * p;
  const cap = r * (1 + .25 * Math.sin(Math.PI * p)), k = .5522847498;
  const point = (along: number, across: number) => `${s.from[0] + ux * along - uy * across} ${s.from[1] + uy * along + ux * across}`;
  return `M${point(0, r)} L${point(end, r)} C${point(end + cap*k, r)} ${point(end + cap, r*k)} ${point(end + cap, 0)} C${point(end + cap, -r*k)} ${point(end + cap*k, -r)} ${point(end, -r)} L${point(0, -r)} C${point(-r*k, -r)} ${point(-r, -r*k)} ${point(-r, 0)} C${point(-r, r*k)} ${point(-r*k, r)} ${point(0, r)} Z`;
}
