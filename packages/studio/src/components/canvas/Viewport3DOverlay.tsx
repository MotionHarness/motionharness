import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Check, ChevronDown, ChevronUp, Copy, Eye, EyeOff, Hand, MessageSquarePlus, RotateCcw, ZoomIn } from 'lucide-react';
import type { Viewport3DCameraReport, Viewport3DPose } from '@motionharness/sdk/standard';
import { Button } from '@motionharness/ui/button';
import { useStudioI18n } from '../../lib/i18n.js';
import type { ViewportState } from '../../studio/viewport.js';
import {
  cameraBasis,
  cameraFrustum,
  dollyPose,
  formatPoseJson,
  panPose,
  projectPoint,
  type CameraTrailSample,
  type View3DAxis,
} from '../../studio/viewport-3d.js';

export function Viewport3DOverlay({
  viewport,
  settings,
  time,
  freePose,
  authoredCamera,
  trail,
  showTrajectory,
  onToggleTrajectory,
  onReset,
  onSendToAgent,
  onSnapAxis,
  onMove,
  onChangePose,
}: {
  viewport: ViewportState;
  settings: { width: number; height: number };
  time: number;
  freePose: Viewport3DPose;
  authoredCamera?: Viewport3DCameraReport;
  trail: readonly CameraTrailSample[];
  showTrajectory: boolean;
  onToggleTrajectory(): void;
  onReset(): void;
  onSendToAgent?(): void;
  onSnapAxis(axis: View3DAxis): void;
  onMove?(forward: number, right: number, up: number): void;
  onChangePose?(pose: Viewport3DPose): void;
}) {
  const { text } = useStudioI18n();
  const [copied, setCopied] = useState(false);
  const holdTimer = useRef<number | undefined>(undefined);
  const toolDrag = useRef<{ mode: 'pan' | 'zoom'; pointer: number; x: number; y: number } | undefined>(undefined);
  const poseRef = useRef(freePose);
  poseRef.current = freePose;
  const width = settings.width * viewport.scale;
  const height = settings.height * viewport.scale;
  const aspect = settings.width / Math.max(1, settings.height);

  const stopHold = () => {
    if (holdTimer.current !== undefined) {
      window.clearInterval(holdTimer.current);
      holdTimer.current = undefined;
    }
  };

  const startHold = (forward: number, right: number, up: number) => (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !onMove) return;
    event.preventDefault();
    event.stopPropagation();
    stopHold();
    onMove(forward, right, up);
    holdTimer.current = window.setInterval(() => onMove(forward, right, up), 50);
  };

  const beginToolDrag = (mode: 'pan' | 'zoom') => (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !onChangePose) return;
    event.preventDefault();
    event.stopPropagation();
    toolDrag.current = { mode, pointer: event.pointerId, x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const moveToolDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = toolDrag.current;
    if (!drag || drag.pointer !== event.pointerId || !onChangePose) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    drag.x = event.clientX;
    drag.y = event.clientY;
    onChangePose(drag.mode === 'pan'
      ? panPose(poseRef.current, dx, dy, width, height)
      : dollyPose(poseRef.current, dy * 3));
  };

  const endToolDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (toolDrag.current?.pointer !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    toolDrag.current = undefined;
  };

  const copyPose = () => {
    const payload = formatPoseJson(freePose);
    void navigator.clipboard?.writeText(payload).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  const trailSegments: Array<Array<{ x: number; y: number }>> = [];
  if (showTrajectory) {
    const past = trail.filter(item => item.time <= time + 1e-3);
    let currentSegment: Array<{ x: number; y: number }> = [];
    let lastTime: number | undefined;
    for (const item of past) {
      if (lastTime !== undefined && item.time - lastTime > 0.35) {
        if (currentSegment.length > 1) trailSegments.push(currentSegment);
        currentSegment = [];
      }
      const projected = projectPoint(item.position, freePose, aspect, width, height);
      if (projected.visible) {
        currentSegment.push({ x: projected.x, y: projected.y });
        lastTime = item.time;
      } else {
        if (currentSegment.length > 1) trailSegments.push(currentSegment);
        currentSegment = [];
        lastTime = undefined;
      }
    }
    if (currentSegment.length > 1) trailSegments.push(currentSegment);
  }

  const frustum = showTrajectory && authoredCamera ? cameraFrustum(authoredCamera) : undefined;
  const apex = frustum ? projectPoint(frustum.apex, freePose, aspect, width, height) : undefined;
  const corners = frustum ? frustum.corners.map(corner => projectPoint(corner, freePose, aspect, width, height)) : undefined;
  const upTri = frustum ? [
    projectPoint(frustum.upBaseLeft, freePose, aspect, width, height),
    projectPoint(frustum.upBaseRight, freePose, aspect, width, height),
    projectPoint(frustum.upApex, freePose, aspect, width, height),
  ] : undefined;

  const { right, up, forward } = cameraBasis(freePose);
  const axes: Array<{ axis: View3DAxis; label: string; color: string; x: number; y: number; depth: number }> = ([
    { axis: 'x' as const, label: 'X', color: '#ff5d5d', x: right[0], y: -up[0], depth: forward[0] },
    { axis: 'y' as const, label: 'Y', color: '#4cd964', x: right[1], y: -up[1], depth: forward[1] },
    { axis: 'z' as const, label: 'Z', color: '#4da3ff', x: right[2], y: -up[2], depth: forward[2] },
  ]).sort((a, b) => b.depth - a.depth);

  return (
    <div
      className="studio-view3d-layer"
      data-studio-view3d-overlay=""
      style={{ left: viewport.x, top: viewport.y, width, height }}
    >
      {showTrajectory && (trailSegments.length > 0 || (apex && corners)) && (
        <svg className="studio-view3d-svg" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
          {trailSegments.map((segment, index) => (
            <polyline
              key={index}
              className="studio-view3d-trail"
              fill="none"
              points={segment.map(point => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' ')}
            />
          ))}
          {apex?.visible && corners && corners.every(point => point.visible) && (
            <g className="studio-view3d-frustum">
              {corners.map((corner, index) => (
                <line key={index} x1={apex.x} y1={apex.y} x2={corner.x} y2={corner.y} />
              ))}
              <polygon points={corners.map(point => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' ')} />
              {upTri && upTri.every(point => point.visible) && (
                <polygon
                  className="studio-view3d-frustum-up"
                  points={upTri.map(point => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' ')}
                />
              )}
              <circle className="studio-view3d-camera-dot" cx={apex.x} cy={apex.y} r={3.5} />
            </g>
          )}
        </svg>
      )}

      <div className="studio-view3d-bar" role="toolbar" aria-label={text('3D 自由视角操作')}>
        <Button
          data-telemetry-id="components.canvas.view3d.reset"
          variant="outline"
          size="sm"
          className="studio-view3d-btn"
          onClick={onReset}
        >
          <RotateCcw size={12} />
          <span>{text('回到作品镜头')}</span>
        </Button>
        <Button
          data-telemetry-id="components.canvas.view3d.trajectory"
          variant="ghost"
          size="sm"
          className="studio-view3d-btn"
          aria-pressed={showTrajectory}
          onClick={onToggleTrajectory}
          title={text('显示或隐藏作品相机视锥体与轨迹')}
        >
          {showTrajectory ? <Eye size={12} /> : <EyeOff size={12} />}
          <span>{text('相机轨迹')}</span>
        </Button>
        {onSendToAgent && (
          <Button
            data-telemetry-id="components.canvas.view3d.send-agent"
            variant="outline"
            size="sm"
            className="studio-view3d-btn studio-view3d-primary"
            onClick={onSendToAgent}
          >
            <MessageSquarePlus size={12} />
            <span>{text('用此机位发给 Agent')}</span>
          </Button>
        )}
        <Button
          data-telemetry-id="components.canvas.view3d.copy"
          variant="ghost"
          size="icon-sm"
          className="studio-view3d-btn"
          aria-label={text('复制机位坐标')}
          title={text(copied ? '已复制机位' : '复制机位坐标')}
          onClick={copyPose}
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
        </Button>
      </div>

      <div className="studio-view3d-nav" aria-label={text('3D 空间导航')}>
        {onChangePose && (
          <div className="studio-view3d-tools">
            <button
              type="button"
              data-telemetry-id="components.canvas.view3d.drag-pan"
              className="studio-view3d-tool"
              aria-label={text('按住拖动平移视角')}
              title={text('按住拖动平移视角 (右键/Shift+拖动)')}
              onPointerDown={beginToolDrag('pan')}
              onPointerMove={moveToolDrag}
              onPointerUp={endToolDrag}
              onPointerCancel={endToolDrag}
            >
              <Hand size={13} />
            </button>
            <button
              type="button"
              data-telemetry-id="components.canvas.view3d.drag-zoom"
              className="studio-view3d-tool"
              aria-label={text('按住上下拖动缩放视角')}
              title={text('按住上下拖动推拉视角 (滚轮)')}
              onPointerDown={beginToolDrag('zoom')}
              onPointerMove={moveToolDrag}
              onPointerUp={endToolDrag}
              onPointerCancel={endToolDrag}
            >
              <ZoomIn size={13} />
            </button>
          </div>
        )}

        {onMove && (
          <div className="studio-view3d-pad" role="group" aria-label={text('空间移动方向')}>
            <button
              type="button"
              data-telemetry-id="components.canvas.view3d.move-up"
              className="studio-view3d-pad-btn studio-view3d-pad-e"
              aria-label={text('向上升高视角')}
              title={text('上升 (E)')}
              onPointerDown={startHold(0, 0, 1)}
              onPointerUp={stopHold}
              onPointerLeave={stopHold}
              onPointerCancel={stopHold}
            >
              <ChevronUp size={12} />
            </button>
            <button
              type="button"
              data-telemetry-id="components.canvas.view3d.move-forward"
              className="studio-view3d-pad-btn studio-view3d-pad-w"
              aria-label={text('向前移动视角')}
              title={text('前进 (W)')}
              onPointerDown={startHold(1, 0, 0)}
              onPointerUp={stopHold}
              onPointerLeave={stopHold}
              onPointerCancel={stopHold}
            >
              <ArrowUp size={12} />
            </button>
            <button
              type="button"
              data-telemetry-id="components.canvas.view3d.move-down"
              className="studio-view3d-pad-btn studio-view3d-pad-q"
              aria-label={text('向下降低视角')}
              title={text('下降 (Q)')}
              onPointerDown={startHold(0, 0, -1)}
              onPointerUp={stopHold}
              onPointerLeave={stopHold}
              onPointerCancel={stopHold}
            >
              <ChevronDown size={12} />
            </button>
            <button
              type="button"
              data-telemetry-id="components.canvas.view3d.move-left"
              className="studio-view3d-pad-btn studio-view3d-pad-a"
              aria-label={text('向左平移视角')}
              title={text('左移 (A)')}
              onPointerDown={startHold(0, -1, 0)}
              onPointerUp={stopHold}
              onPointerLeave={stopHold}
              onPointerCancel={stopHold}
            >
              <ArrowLeft size={12} />
            </button>
            <button
              type="button"
              data-telemetry-id="components.canvas.view3d.move-backward"
              className="studio-view3d-pad-btn studio-view3d-pad-s"
              aria-label={text('向后移动视角')}
              title={text('后退 (S)')}
              onPointerDown={startHold(-1, 0, 0)}
              onPointerUp={stopHold}
              onPointerLeave={stopHold}
              onPointerCancel={stopHold}
            >
              <ArrowDown size={12} />
            </button>
            <button
              type="button"
              data-telemetry-id="components.canvas.view3d.move-right"
              className="studio-view3d-pad-btn studio-view3d-pad-d"
              aria-label={text('向右平移视角')}
              title={text('右移 (D)')}
              onPointerDown={startHold(0, 1, 0)}
              onPointerUp={stopHold}
              onPointerLeave={stopHold}
              onPointerCancel={stopHold}
            >
              <ArrowRight size={12} />
            </button>
          </div>
        )}

        <div className="studio-view3d-gizmo" aria-label={text('3D 方位轴')}>
          <svg width={56} height={56} viewBox="-28 -28 56 56" aria-hidden="true">
            {axes.map(item => (
              <line
                key={item.axis}
                x1={0}
                y1={0}
                x2={item.x * 18}
                y2={item.y * 18}
                stroke={item.color}
                strokeWidth={1.6}
                strokeLinecap="round"
              />
            ))}
          </svg>
          {axes.map(item => (
            <button
              key={item.axis}
              type="button"
              data-telemetry-id={`components.canvas.view3d.axis.${item.axis}`}
              className="studio-view3d-axis"
              style={{
                left: `${28 + item.x * 19}px`,
                top: `${28 + item.y * 19}px`,
                backgroundColor: item.color,
              }}
              title={text(`切换到 ${item.label} 轴视角`)}
              onClick={() => onSnapAxis(item.axis)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
