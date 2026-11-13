import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { useNumericDrag } from '@motionharness/ui/dial';
import { useStudioI18n } from '../../lib/i18n.js';
import { exportTime } from '../../studio/export-range.js';

/** Relative horizontal motion uses the numeric editor's gesture engine.
 * Only the face springs home on release; the selected time stays put. */
export function ExportJogWheel({ time, duration, fps, disabled, contextKey, seek, begin }: {
  time: number; duration: number; fps: number; disabled: boolean; contextKey: string;
  seek(time: number): void;
  begin?(): void;
}) {
  const { text } = useStudioI18n(), description = useId();
  const [angle, setAngle] = useState(0), [dragging, setDragging] = useState(false);
  const origin = useRef<{ time: number; version: string } | null>(null), mounted = useRef(false);
  const version = JSON.stringify([contextKey, duration, fps]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const reset = () => {
    origin.current = null;
    if (mounted.current) { setAngle(0); setDragging(false); }
  };
  const clamp = (value: number) => exportTime(Math.max(0, Math.min(duration, value)));
  const drag = useNumericDrag({
    axis: 'horizontal', disabled, readVersion: () => version,
    onMove: distance => {
      const start = origin.current;
      if (!start || start.version !== version) return;
      // Like NumericEditor: two pixels per step, with Shift precision handled by the shared hook.
      seek(clamp(start.time + Math.round(distance / 2) / fps));
      setAngle(Math.max(-60, Math.min(60, distance * .65)));
    },
    onEnd: reset,
    onCancel: () => {
      const start = origin.current;
      if (mounted.current && !disabled && start?.version === version) seek(clamp(start.time));
      reset();
    },
  });
  useEffect(() => { drag.cancel(); }, [version]);
  const step = (direction: number) => { if (!disabled) seek(clamp(time + direction / fps)); };
  return <div className="studio-export-jog" data-dragging={dragging || undefined}>
      <div className="studio-export-time-readout"><span>{text('预览时间')}</span><b>{time.toFixed(3)}<small>s</small></b></div>
      <div className="studio-export-jog-ring">
        <button type="button" data-slot="dial" className="studio-export-jog-wheel" role="spinbutton"
          data-telemetry-id="export.jog.wheel" aria-label={text('预览微调转轮')} aria-valuemin={0} aria-valuemax={duration} aria-valuenow={time}
          aria-valuetext={text('{0} 秒', [Number(time.toFixed(6))])} aria-describedby={description} disabled={disabled}
          style={{ '--mh-ui-dial-angle': `${angle}deg` } as CSSProperties}
          onPointerDown={event => {
            if (disabled || event.button !== 0 || drag.active() || event.currentTarget.ownerDocument.pointerLockElement) return;
            event.preventDefault(); event.stopPropagation(); event.currentTarget.focus({ preventScroll: true });
            begin?.();
            origin.current = { time, version }; setDragging(true); drag.start(event);
          }}
          onBlur={() => { if (drag.active()) drag.cancel(); }}
          onKeyDown={event => {
            if (disabled || drag.active() || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
            const direction = ({ ArrowLeft: -1, ArrowRight: 1, ArrowDown: -1, ArrowUp: 1, PageDown: -10, PageUp: 10 } as Record<string, number>)[event.key];
            if (direction === undefined && event.key !== 'Home' && event.key !== 'End') return;
            event.preventDefault(); event.stopPropagation();
            if (direction !== undefined) step(direction); else seek(event.key === 'Home' ? 0 : duration);
          }}>
          <span data-slot="dial-face" className="studio-export-jog-face" aria-hidden="true"><i/><span/></span>
        </button>
      </div>
    <span id={description} className="sr-only">{text('左右拖动微调，松手回中')}。{text('Shift 精细调节 · Esc 取消')}</span>
  </div>;
}
