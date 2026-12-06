import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useStudioI18n } from '../../lib/i18n.js';
import { exportTime, type ExportRange } from '../../studio/export-range.js';

type Target = 'preview' | 'start' | 'end';

/** Range endpoints and the independent preview cursor share project-time coordinates. */
export function ExportRangeTimeline({ duration, fps, time, range, rangeInputs, rangeLabel, previewLabel, disabled, seek, trim, begin }: {
  duration: number; fps: number; time: number; range?: ExportRange; rangeInputs?: ReactNode; disabled: boolean;
  seek(time: number): void; trim?(range: ExportRange, edge: 'start' | 'end'): void;
  rangeLabel?: string; previewLabel?: string; begin?(): void;
}) {
  const { text } = useStudioI18n();
  const track = useRef<HTMLDivElement>(null);
  const currentRange = useRef(range); currentRange.current = range;
  const [activeTarget, setActiveTarget] = useState<Target | null>(null);
  const gesture = useRef<{ pointer: number; element: HTMLElement; target: Target; range?: ExportRange; offset: number } | null>(null);
  const cancel = () => {
    const active = gesture.current; gesture.current = null;
    setActiveTarget(null);
    if (active?.element.hasPointerCapture?.(active.pointer)) active.element.releasePointerCapture(active.pointer);
  };
  useEffect(() => { cancel(); }, [disabled, duration, fps, Boolean(range)]);
  useEffect(() => {
    window.addEventListener('blur', cancel);
    return () => { cancel(); window.removeEventListener('blur', cancel); };
  }, []);
  const move = (target: Target, value: number, initial = range) => {
    if (disabled) return;
    if (target === 'preview') { seek(exportTime(Math.max(0, Math.min(duration, value)))); return; }
    if (!initial) return;
    // Preserve sub-frame selections entered by hand; dragging never expands the other edge.
    const gap = Math.min(1 / fps, initial.end - initial.start);
    const next = target === 'start'
      ? { start: exportTime(Math.max(0, Math.min(initial.end - gap, value))), end: initial.end }
      : { start: initial.start, end: exportTime(Math.min(duration, Math.max(initial.start + gap, value))) };
    trim?.(next, target);
  };
  const pointerTime = (event: PointerEvent<HTMLElement>) => {
    const bounds = track.current?.getBoundingClientRect();
    return bounds?.width ? (event.clientX - bounds.left) / bounds.width * duration : undefined;
  };
  const pointerDown = (event: PointerEvent<HTMLElement>, target: Target) => {
    if (disabled || event.button !== 0 || (target !== 'preview' && !range)) return;
    event.preventDefault(); event.stopPropagation(); cancel();
    begin?.();
    // Focusing a handle commits any active time input before we capture the drag range.
    flushSync(() => event.currentTarget.focus({ preventScroll: true }));
    const initial = currentRange.current;
    const value = pointerTime(event);
    gesture.current = { pointer: event.pointerId, element: event.currentTarget, target, range: initial, offset: target !== 'preview' && value !== undefined ? value - initial![target] : 0 };
    setActiveTarget(target);
    event.currentTarget.setPointerCapture?.(event.pointerId);
    if (value !== undefined && target === 'preview') move(target, value, initial);
  };
  const pointerMove = (event: PointerEvent<HTMLElement>) => {
    const active = gesture.current;
    if (!active || active.pointer !== event.pointerId) return;
    const value = pointerTime(event);
    if (value !== undefined) move(active.target, Number((value - active.offset).toFixed(6)), active.range);
  };
  const handlers = {
    onPointerMove: pointerMove,
    onPointerUp: (event: PointerEvent<HTMLElement>) => { if (gesture.current?.pointer === event.pointerId) { pointerMove(event); cancel(); } },
    onPointerCancel: cancel,
    onLostPointerCapture: cancel,
  };
  const keyDown = (event: KeyboardEvent<HTMLElement>, target: Target) => {
    if (disabled || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    const current = target === 'preview' ? time : range?.[target];
    if (current === undefined) return;
    move(target, event.key === 'Home' ? 0 : event.key === 'End' ? duration : current + (event.key === 'ArrowRight' ? 1 : -1) * (event.shiftKey ? 10 : 1) / fps);
  };
  const percent = (value: number) => `${Math.max(0, Math.min(100, value / duration * 100))}%`;
  const seconds = (value: number) => text('{0} 秒', [Number(value.toFixed(6))]);
  const readout = (value: number) => Number(value.toFixed(3));
  const gap = range ? Math.min(1 / fps, range.end - range.start) : 0;
  // Keep the ruler readable at any project length, with five subdivisions per major tick.
  const magnitude = 10 ** Math.floor(Math.log10(duration / 4));
  const majorStep = ([1, 2, 5, 10].find(step => step * magnitude >= duration / 4) ?? 10) * magnitude;
  const ticks = Array.from({ length: Math.ceil(duration / (majorStep / 5)) }, (_, index) => ({ time: index * majorStep / 5, major: index % 5 === 0 }));
  const labels = [0, ...ticks.filter(tick => tick.major && tick.time / duration > .14 && tick.time / duration < .86).map(tick => tick.time), duration];
  return <div className="studio-export-timeline" data-disabled={disabled || undefined} data-active={activeTarget ?? undefined}>
    {(range || rangeInputs) && <div className="studio-export-range-readout"><span>{rangeLabel??text('导出范围')}</span>{rangeInputs ?? (range && <b>{readout(range.start)} – {readout(range.end)}<small>s</small></b>)}</div>}
    <div ref={track} className="studio-export-range-track">
      <div className="studio-export-scrubber" role="slider" tabIndex={disabled ? -1 : 0}
        data-telemetry-id="export.timeline.preview" aria-label={previewLabel ?? text('导出预览位置')} aria-valuemin={0} aria-valuemax={duration} aria-valuenow={time} aria-valuetext={seconds(time)} aria-disabled={disabled}
        onPointerDown={event => pointerDown(event, 'preview')} onKeyDown={event => keyDown(event, 'preview')} {...handlers}>
        <div className="studio-export-range-rail" aria-hidden="true">
          {range && <span className="studio-export-range-selection" style={{ left: percent(range.start), width: percent(range.end - range.start) }} />}
        </div>
        <div className="studio-export-range-ruler" aria-hidden="true">
          {ticks.map((tick, index) => <i key={index} className="studio-export-range-tick" data-major={tick.major || undefined} style={{ left: percent(tick.time) }} />)}
          <i className="studio-export-range-tick" data-major style={{ left: '100%' }} />
        </div>
        <i className="studio-export-cursor" style={{ left: percent(time) }} aria-hidden="true" />
      </div>
      {range && (['start', 'end'] as const).map(edge => <button key={edge} type="button" role="slider" className="studio-export-range-handle" data-edge={edge}
        data-telemetry-id={`export.timeline.${edge}`} disabled={disabled} style={{ left: percent(range[edge]) }}
        aria-label={text(edge === 'start' ? '导出起点' : '导出终点')} aria-valuemin={edge === 'start' ? 0 : range.start + gap}
        aria-valuemax={edge === 'start' ? range.end - gap : duration} aria-valuenow={range[edge]} aria-valuetext={seconds(range[edge])}
        onPointerDown={event => pointerDown(event, edge)} onKeyDown={event => keyDown(event, edge)} {...handlers}><span aria-hidden="true" /></button>)}
    </div>
    <div className="studio-export-range-scale" aria-hidden="true">{labels.map((value, index) => <span key={index} style={{ left: percent(value) }}>{readout(value)}{index === labels.length - 1 ? ' s' : ''}</span>)}</div>
  </div>;
}
