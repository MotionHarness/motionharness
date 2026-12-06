import {memo, type ButtonHTMLAttributes, type CSSProperties, type HTMLAttributes, type ReactNode, type Ref} from 'react';

type Tick = {time: number; pixel: number; label: ReactNode};
type Control = ButtonHTMLAttributes<HTMLButtonElement> & {'data-telemetry-id'?: string};
type RangePosition = {left: number; width: number};

/** The host supplies ruler semantics, time mapping and scrub handlers. */
export function TimelineRuler(props: HTMLAttributes<HTMLDivElement> & {ref?: Ref<HTMLDivElement>}) {
  return <div {...props} data-slot="timeline-ruler"/>;
}

export function TimelineTrack(props: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} data-slot="timeline-track"/>;
}

const gridStyle = (spacing: number, scroll: number): CSSProperties => ({
  backgroundSize: `${spacing}px 100%`,
  backgroundPositionX: -(scroll % spacing),
});

export const TimelineGrid = memo(function TimelineGrid({spacing, scroll}: {spacing: number; scroll: number}) {
  return <i data-slot="timeline-grid" data-timeline-grid="" aria-hidden="true" style={gridStyle(spacing, scroll)}/>;
});

export function TimelineRulerTicks({ticks, minorSpacing, scroll, duration}: {
  ticks: readonly Tick[];
  minorSpacing: number;
  scroll: number;
  duration: number;
}) {
  return <>
    <i data-slot="timeline-subticks" aria-hidden="true" style={gridStyle(minorSpacing, scroll)}/>
    {ticks.map(tick => <span key={tick.time} data-slot="timeline-tick" data-tick-time={tick.time}
      data-end={Math.abs(tick.time - duration) < 1e-9 || undefined} style={{left: tick.pixel}}>{tick.label}</span>)}
  </>;
}

export function TimelinePlayhead({x, variant = 'line', ...props}: HTMLAttributes<HTMLElement> & {
  x: number;
  variant?: 'line' | 'cap' | 'overlay';
  'data-timeline-playhead'?: string;
}) {
  return <i {...props} style={{...props.style, left: x}} data-slot="timeline-playhead" data-variant={variant} aria-hidden="true"/>;
}

/** Range positions are in pixels. The host owns clipping against time bounds. */
export function TimelineRange({position, visible, depth = 0, move, start, end, ...props}: HTMLAttributes<HTMLDivElement> & {
  position: RangePosition;
  visible: RangePosition;
  depth?: number;
  move: Control;
  start?: Control;
  end?: Control;
}) {
  return <div {...props} data-slot="timeline-range"
    style={{...props.style, ...position, '--range-depth-weight': `${Math.min(90, depth * 28)}%`} as CSSProperties}>
    <span data-slot="timeline-range-fill" aria-hidden="true"/>
    <span data-slot="timeline-range-visible" aria-hidden="true" style={visible}/>
    <button type="button" {...move} data-slot="timeline-range-move"/>
    {start && <button type="button" {...start} data-slot="timeline-range-edge" data-edge="start"/>}
    {end && <button type="button" {...end} data-slot="timeline-range-edge" data-edge="end"/>}
  </div>;
}
