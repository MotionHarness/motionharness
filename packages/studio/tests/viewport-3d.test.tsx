import { describe, expect, it, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { StudioI18nProvider } from '../src/lib/i18n.js';
import {
  cameraFrustum,
  defaultView3DPose,
  dollyPose,
  formatPoseJson,
  formatPoseNote,
  movePose,
  orbitPose,
  panPose,
  poseFromCamera,
  projectPoint,
  recordCameraTrail,
  snapAxisPose,
} from '../src/studio/viewport-3d.js';
import { CanvasGate, ViewportControls } from '../src/components/canvas/ViewportControls.js';
import { Viewport3DOverlay } from '../src/components/canvas/Viewport3DOverlay.js';

describe('3D viewport math and helpers', () => {
  it('orbits, pans, dollies, and snaps axes around target', () => {
    const base = defaultView3DPose();
    const orbited = orbitPose(base, 80, -40, 800, 600);
    expect(orbited.target).toEqual(base.target);
    expect(orbited.position).not.toEqual(base.position);

    const panned = panPose(base, 50, 20, 800, 600);
    expect(panned.target).not.toEqual(base.target);
    expect(panned.position).not.toEqual(base.position);

    const closer = dollyPose(base, -200);
    const baseDist = Math.hypot(base.position[0], base.position[1], base.position[2]);
    const closerDist = Math.hypot(closer.position[0], closer.position[1], closer.position[2]);
    expect(closerDist).toBeLessThan(baseDist);

    const snapped = snapAxisPose(base, 'x');
    expect(snapped.position[0]).toBeGreaterThan(0);
    expect(Math.abs(snapped.position[1])).toBeLessThan(1e-3);
    expect(Math.abs(snapped.position[2])).toBeLessThan(1e-3);

    const movedForward = movePose(base, 1, 0, 0);
    expect(movedForward.position[2]).toBeLessThan(base.position[2]);
    expect(movedForward.target[2]).toBeLessThan(base.target[2]);
    const movedUp = movePose(base, 0, 0, 1);
    expect(movedUp.position[1]).toBeGreaterThan(base.position[1]);
  });

  it('projects world points and builds camera frustum and deduplicated trail', () => {
    const pose = { position: [0, 0, 5] as const, target: [0, 0, 0] as const, up: [0, 1, 0] as const, fov: 50 };
    const center = projectPoint([0, 0, 0], pose, 16 / 9, 1600, 900);
    expect(center.visible).toBe(true);
    expect(center.x).toBeCloseTo(800, 2);
    expect(center.y).toBeCloseTo(450, 2);

    const behind = projectPoint([0, 0, 10], pose, 16 / 9, 1600, 900);
    expect(behind.visible).toBe(false);

    const camera = { position: [0, 1, 4] as const, target: [0, 0, 0] as const, up: [0, 1, 0] as const, fov: 50, aspect: 16 / 9, near: 0.1, far: 100 };
    const copied = poseFromCamera(camera);
    expect(copied.position).toEqual([0, 1, 4]);
    const frustum = cameraFrustum(camera);
    expect(frustum.corners).toHaveLength(4);

    let trail = recordCameraTrail([], 0.5, camera);
    trail = recordCameraTrail(trail, 0.0, { ...camera, position: [1, 1, 4] });
    trail = recordCameraTrail(trail, 0.5, { ...camera, position: [2, 1, 4] });
    expect(trail).toHaveLength(2);
    expect(trail[0]!.time).toBe(0);
    expect(trail[1]!.position).toEqual([2, 1, 4]);

    let capped: typeof trail = [];
    for (let index = 0; index < 15; index++) {
      capped = recordCameraTrail(capped, index * 0.1, { ...camera, position: [index, 1, 4] }, 10);
    }
    expect(capped).toHaveLength(10);
    expect(capped[0]!.time).toBeCloseTo(0, 5);
    expect(capped[capped.length - 1]!.position).toEqual([14, 1, 4]);

    expect(JSON.parse(formatPoseJson(pose))).toEqual({ position: [0, 0, 5], target: [0, 0, 0], fov: 50 });
    expect(formatPoseNote(pose, 1.25)).toBe('[3D Camera @ 1.25s] position=[0, 0, 5], target=[0, 0, 0], fov=50');
  });
});

describe('3D viewport Studio UI', () => {
  it('renders 3D toggle only when supported and wires overlay actions', () => {
    const onToggle = vi.fn(), onReset = vi.fn(), onSend = vi.fn(), onSnap = vi.fn(), onTrail = vi.fn();
    const { rerender, queryByLabelText, getByLabelText, getByText } = render(
      <StudioI18nProvider locale="zh-CN">
        <ViewportControls scale={1} hand={false} onHand={() => {}} onScale={() => {}} onFit={() => {}} />
      </StudioI18nProvider>
    );
    expect(queryByLabelText('进入 3D 自由视角')).toBeNull();

    rerender(
      <StudioI18nProvider locale="zh-CN">
        <ViewportControls scale={1} hand={false} onHand={() => {}} onScale={() => {}} onFit={() => {}} view3dSupported view3dActive={false} onToggleView3D={onToggle} />
      </StudioI18nProvider>
    );
    fireEvent.click(getByLabelText('进入 3D 自由视角'));
    expect(onToggle).toHaveBeenCalledTimes(1);

    const pose = defaultView3DPose();
    const authored = { position: [0, 1, 4] as const, target: [0, 0, 0] as const, up: [0, 1, 0] as const, fov: 50, aspect: 16 / 9, near: 0.1, far: 100 };
    const { container } = render(
      <StudioI18nProvider locale="zh-CN">
        <CanvasGate viewport={{ x: 0, y: 0, scale: 1 }} settings={{ width: 1280, height: 720, fps: 30, duration: 5 }} time={1} annotated freeView />
        <Viewport3DOverlay
          viewport={{ x: 0, y: 0, scale: 1 }}
          settings={{ width: 1280, height: 720 }}
          time={0.2}
          freePose={pose}
          authoredCamera={authored}
          trail={[{ time: 0, position: [0, 1, 4] }, { time: 0.2, position: [1, 1, 4] }, { time: 0.4, position: [2, 1, 4] }]}
          showTrajectory
          onToggleTrajectory={onTrail}
          onReset={onReset}
          onSendToAgent={onSend}
          onSnapAxis={onSnap}
        />
      </StudioI18nProvider>
    );
    expect(container.querySelector('.studio-canvas-gate')?.getAttribute('data-free-view')).toBe('true');
    const polyline = container.querySelector('.studio-view3d-trail');
    expect(polyline?.getAttribute('points')?.split(' ')).toHaveLength(2);
    fireEvent.click(getByText('回到作品镜头'));
    expect(onReset).toHaveBeenCalledTimes(1);
    fireEvent.click(getByText('相机轨迹'));
    expect(onTrail).toHaveBeenCalledTimes(1);
    fireEvent.click(getByText('用此机位发给 Agent'));
    expect(onSend).toHaveBeenCalledTimes(1);
    fireEvent.click(getByText('X'));
    expect(onSnap).toHaveBeenCalledWith('x');
  });
});
