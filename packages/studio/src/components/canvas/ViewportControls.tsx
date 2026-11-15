import { useStudioI18n } from "../../lib/i18n.js";
import { useState, type ReactNode } from "react";
import { Hand, ChevronRight } from "lucide-react";
import { Button } from "@motionharness/ui/button";
import { Fader } from "@motionharness/ui/fader";
export function ViewportControls({
  scale,
  hand,
  onHand,
  onScale,
  onFit,
  settings,
}: {
  scale: number;
  hand: boolean;
  onHand(): void;
  onScale(scale: number): void;
  onFit(): void;
  settings?: ReactNode;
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
