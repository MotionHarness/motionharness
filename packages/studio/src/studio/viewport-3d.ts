import type { Vec3, Viewport3DCameraReport, Viewport3DPose } from '@motionharness/sdk/standard';

export interface CameraTrailSample {
  readonly time: number;
  readonly position: Vec3;
}

export interface ProjectedPoint {
  readonly x: number;
  readonly y: number;
  readonly depth: number;
  readonly visible: boolean;
}

export type View3DAxis = 'x' | 'y' | 'z' | '-x' | '-y' | '-z';

function sub(a: Vec3, b: Vec3): Vec3 { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function add(a: Vec3, b: Vec3): Vec3 { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
function scale(v: Vec3, s: number): Vec3 { return [v[0] * s, v[1] * s, v[2] * s]; }
function dot(a: Vec3, b: Vec3): number { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function length(v: Vec3): number { return Math.hypot(v[0], v[1], v[2]); }
function normalize(v: Vec3, fallback: Vec3 = [0, 0, -1]): Vec3 {
  const len = length(v);
  return len > 1e-8 ? [v[0] / len, v[1] / len, v[2] / len] : fallback;
}

export function cameraBasis(pose: Viewport3DPose): { forward: Vec3; right: Vec3; up: Vec3 } {
  const forward = normalize(sub(pose.target, pose.position), [0, 0, -1]);
  const worldUp = normalize(pose.up ?? [0, 1, 0], [0, 1, 0]);
  let right = cross(forward, worldUp);
  if (length(right) < 1e-6) {
    const alt: Vec3 = Math.abs(forward[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    right = cross(forward, alt);
  }
  const unitRight = normalize(right, [1, 0, 0]);
  const unitUp = normalize(cross(unitRight, forward), [0, 1, 0]);
  return { forward, right: unitRight, up: unitUp };
}

export function poseFromCamera(camera: Viewport3DCameraReport): Viewport3DPose {
  return {
    position: [...camera.position],
    target: [...camera.target],
    up: [...camera.up],
    fov: camera.fov,
    near: camera.near,
    far: camera.far,
  };
}

export function defaultView3DPose(): Viewport3DPose {
  return { position: [0, 2, 6], target: [0, 0, 0], up: [0, 1, 0], fov: 50, near: 0.1, far: 1000 };
}

export function orbitPose(pose: Viewport3DPose, dx: number, dy: number, width: number, height: number): Viewport3DPose {
  const offset = sub(pose.position, pose.target);
  const radius = Math.max(0.05, length(offset));
  const theta = Math.atan2(offset[0], offset[2]) - (dx / Math.max(1, width)) * Math.PI * 2;
  const phiRaw = Math.acos(Math.max(-1, Math.min(1, offset[1] / radius))) - (dy / Math.max(1, height)) * Math.PI * 1.5;
  const phi = Math.max(0.03, Math.min(Math.PI - 0.03, phiRaw));
  const sinPhi = Math.sin(phi);
  const nextPos: Vec3 = [
    pose.target[0] + radius * sinPhi * Math.sin(theta),
    pose.target[1] + radius * Math.cos(phi),
    pose.target[2] + radius * sinPhi * Math.cos(theta),
  ];
  return { ...pose, position: nextPos, up: [0, 1, 0] };
}

export function panPose(pose: Viewport3DPose, dx: number, dy: number, width: number, height: number): Viewport3DPose {
  const dist = Math.max(0.05, length(sub(pose.position, pose.target)));
  const fovRad = ((pose.fov ?? 50) * Math.PI) / 180;
  const worldHeight = 2 * dist * Math.tan(fovRad / 2);
  const pixelScale = worldHeight / Math.max(1, height);
  const { right, up } = cameraBasis(pose);
  const delta = add(scale(right, -dx * pixelScale), scale(up, dy * pixelScale));
  return { ...pose, position: add(pose.position, delta), target: add(pose.target, delta) };
}

export function dollyPose(pose: Viewport3DPose, deltaY: number): Viewport3DPose {
  const offset = sub(pose.position, pose.target);
  const dist = Math.max(0.05, length(offset));
  const factor = Math.exp(Math.max(-2, Math.min(2, deltaY * 0.0016)));
  const nextDist = Math.max(0.05, Math.min(1e5, dist * factor));
  const dir = normalize(offset, [0, 0, 1]);
  return { ...pose, position: add(pose.target, scale(dir, nextDist)) };
}

export function movePose(pose: Viewport3DPose, forwardStep: number, rightStep: number, upStep: number): Viewport3DPose {
  const dist = Math.max(0.5, length(sub(pose.position, pose.target)));
  const speed = dist * 0.06;
  const { forward, right } = cameraBasis(pose);
  const worldUp: Vec3 = [0, 1, 0];
  const delta = add(
    add(scale(forward, forwardStep * speed), scale(right, rightStep * speed)),
    scale(worldUp, upStep * speed),
  );
  return { ...pose, position: add(pose.position, delta), target: add(pose.target, delta) };
}

export function snapAxisPose(pose: Viewport3DPose, axis: View3DAxis): Viewport3DPose {
  const dist = Math.max(0.5, length(sub(pose.position, pose.target)));
  const dir: Vec3 = axis === 'x' ? [1, 0, 0]
    : axis === '-x' ? [-1, 0, 0]
    : axis === 'y' ? [0, 1, 0.001]
    : axis === '-y' ? [0, -1, 0.001]
    : axis === 'z' ? [0, 0, 1]
    : [0, 0, -1];
  const unit = normalize(dir, [0, 0, 1]);
  return { ...pose, position: add(pose.target, scale(unit, dist)), up: [0, 1, 0] };
}

export function projectPoint(point: Vec3, pose: Viewport3DPose, aspect: number, width: number, height: number): ProjectedPoint {
  const { forward, right, up } = cameraBasis(pose);
  const rel = sub(point, pose.position);
  const z = dot(rel, forward);
  if (z <= 1e-4) return { x: 0, y: 0, depth: z, visible: false };
  const xCam = dot(rel, right);
  const yCam = dot(rel, up);
  const fovRad = ((pose.fov ?? 50) * Math.PI) / 180;
  const tanHalf = Math.tan(fovRad / 2);
  const ndcX = xCam / (z * tanHalf * Math.max(1e-4, aspect));
  const ndcY = yCam / (z * tanHalf);
  return {
    x: (ndcX * 0.5 + 0.5) * width,
    y: (0.5 - ndcY * 0.5) * height,
    depth: z,
    visible: Number.isFinite(ndcX) && Number.isFinite(ndcY),
  };
}

export interface FrustumGeometry {
  readonly apex: Vec3;
  readonly corners: readonly [Vec3, Vec3, Vec3, Vec3];
  readonly upApex: Vec3;
  readonly upBaseLeft: Vec3;
  readonly upBaseRight: Vec3;
}

export function cameraFrustum(camera: Viewport3DCameraReport, referenceDistance?: number): FrustumGeometry {
  const { forward, right, up } = cameraBasis(camera);
  const targetDist = length(sub(camera.target, camera.position));
  const depth = Math.max(0.35, Math.min(2.5, (referenceDistance ?? targetDist) * 0.22));
  const halfH = depth * Math.tan(((camera.fov * Math.PI) / 180) / 2);
  const halfW = halfH * Math.max(0.1, camera.aspect);
  const center = add(camera.position, scale(forward, depth));
  const tl = add(add(center, scale(up, halfH)), scale(right, -halfW));
  const tr = add(add(center, scale(up, halfH)), scale(right, halfW));
  const br = add(add(center, scale(up, -halfH)), scale(right, halfW));
  const bl = add(add(center, scale(up, -halfH)), scale(right, -halfW));
  const upBaseLeft = add(add(center, scale(up, halfH * 1.08)), scale(right, -halfW * 0.26));
  const upBaseRight = add(add(center, scale(up, halfH * 1.08)), scale(right, halfW * 0.26));
  const upApex = add(center, scale(up, halfH * 1.42));
  return { apex: camera.position, corners: [tl, tr, br, bl], upApex, upBaseLeft, upBaseRight };
}

export function recordCameraTrail(trail: readonly CameraTrailSample[], time: number, camera: Viewport3DCameraReport, limit = 600): CameraTrailSample[] {
  const sample: CameraTrailSample = { time, position: [...camera.position] };
  const next = trail.filter(item => Math.abs(item.time - time) > 0.015);
  next.push(sample);
  next.sort((a, b) => a.time - b.time);
  if (next.length <= limit) return next;
  const reduced: CameraTrailSample[] = [];
  const last = next.length - 1;
  for (let index = 0; index < limit; index++) {
    const pick = index === limit - 1 ? last : Math.round((index / (limit - 1)) * last);
    reduced.push(next[pick]!);
  }
  return reduced;
}

function round(value: number): number {
  const scaled = Math.round(value * 1000) / 1000;
  return Object.is(scaled, -0) ? 0 : scaled;
}

export function formatPoseJson(pose: Viewport3DPose): string {
  return JSON.stringify({
    position: pose.position.map(round),
    target: pose.target.map(round),
    ...(pose.fov !== undefined ? { fov: round(pose.fov) } : {}),
  });
}

export function formatPoseNote(pose: Viewport3DPose, time?: number): string {
  const pos = pose.position.map(round).join(', ');
  const tgt = pose.target.map(round).join(', ');
  const fov = pose.fov !== undefined ? `, fov=${round(pose.fov)}` : '';
  const at = time !== undefined ? ` @ ${round(time)}s` : '';
  return `[3D Camera${at}] position=[${pos}], target=[${tgt}]${fov}`;
}
