import { useStudioI18n } from "../../lib/i18n.js";
import { useState, type ReactNode } from "react";
import { Hand, ChevronRight, Orbit } from "lucide-react";
import { Button } from "@motionharness/ui/button";
import { Fader } from "@motionharness/ui/fader";
import { Annot } from "../common/Annot.js";
import type { ViewportState } from "../../studio/viewport.js";

export function CanvasGate({
  viewport,
  settings,
  time,
  annotated = false,
  freeView = false,
}: {
  viewport: ViewportState;
  settings: { width: number; height: number; fps: number; duration: number };
  time?: number;
  annotated?: boolean;
  freeView?: boolean;
}) {
  const { x, y, scale } = viewport;
  const style = annotated
    ? { left: x, top: y, width: settings.width * scale, height: settings.height * scale }
    : { left: 0, top: 0, transform: `translate(${x}px, ${y}px)`, width: settings.width * scale, height: settings.height * scale };
  return (
    <div className="studio-canvas-gate" data-free-view={freeView ? "true" : undefined} aria-hidden={annotated ? undefined : true} style={style}>
      <i aria-hidden="true" /><i aria-hidden="true" /><i aria-hidden="true" /><i aria-hidden="true" />
      {annotated && time !== undefined && <>
        <span className="studio-gate-annot" data-at="tl" aria-hidden="true">
          {freeView ? <><Annot en="FREE VIEW" zh="自由视角" /><b><Annot en="NOT EXPORTED" zh="不影响导出" /></b></> : <><Annot en="VIEWER" zh="监视器" /><b>{settings.width} × {settings.height}</b></>}
        </span>
        <span className="studio-gate-annot" data-at="tr" aria-hidden="true"><b>{settings.fps}</b><Annot en="FPS" zh="帧" /></span>
        <span className="studio-gate-annot" data-at="bl" aria-hidden="true"><Annot en="FRAME" zh="帧号" /><b>{String(Math.round(time * settings.fps)).padStart(4, '0')} / {String(Math.round(settings.duration * settings.fps)).padStart(4, '0')}</b></span>
      </>}
    </div>
  );
}
export function ViewportControls({
  scale,
  hand,
  onHand,
  onScale,
  onFit,
  settings,
  view3dSupported = false,
  view3dActive = false,
  onToggleView3D,
}: {
  scale: number;
  hand: boolean;
  onHand(): void;
  onScale(scale: number): void;
  onFit(): void;
  settings?: ReactNode;
  view3dSupported?: boolean;
  view3dActive?: boolean;
  onToggleView3D?(): void;
}) {
  const {text}=useStudioI18n();
  const [open, setOpen] = useState(true);
  return (
    <>
      <Button data-telemetry-id="components.canvas.viewport-controls.button.001"
        variant="ghost"
        className="studio-view-toggle"
        size="sm"
        aria-expanded={open}
        aria-label={text(open ? "收起监视器缩放控制" : "展开监视器缩放控制")}
        onClick={() => setOpen((value) => !value)}
      >
        {open ? <ChevronRight size={14} /> : "VIEW"}
      </Button>
      <Button data-telemetry-id="components.canvas.viewport-controls.button.002"
        variant="outline"
        size="icon-sm"
        className="studio-view-hand"
        aria-label={text("拖动画布视野")}
        aria-pressed={hand}
        title={text("拖动画布视野")}
        onClick={onHand}
      >
        <Hand />
      </Button>
      {view3dSupported && onToggleView3D && (
        <Button data-telemetry-id="components.canvas.viewport-controls.button.view3d"
          variant="outline"
          size="icon-sm"
          className="studio-view-hand studio-view-3d"
          aria-label={text(view3dActive ? "退出 3D 自由视角" : "进入 3D 自由视角")}
          aria-pressed={view3dActive}
          title={text(view3dActive ? "退出 3D 自由视角 (Esc)" : "3D 自由视角 (Alt+拖动)")}
          onClick={onToggleView3D}
        >
          <Orbit />
        </Button>
      )}
      {open && (
        <>
          <Button data-telemetry-id="components.canvas.viewport-controls.button.003"
            variant="outline"
            size="sm"
            className="studio-view-fit"
            aria-label={text("适合画布")}
            onClick={onFit}
          >
            {text("适合")}
          </Button>
          <Fader
            density="compact"
            track="well"
            readout={`${Math.round(scale * 100)}%`}
            aria-label={text("监视器画面缩放")}
            min={50}
            max={250}
            step={1}
            value={[Math.round(scale * 100)]}
            onValueChange={([value]) => onScale(value / 100)}
          />
        </>
      )}
      {settings}
    </>
  );
}
