import type {ButtonHTMLAttributes, CSSProperties, HTMLAttributes} from 'react';

type Control = ButtonHTMLAttributes<HTMLButtonElement> & {'data-telemetry-id'?: string};

export const audioClipHeight = 40;

/** Clip coordinates are pixels relative to the viewport. Trim grips are
 * available only at actual endpoints, including endpoints on its boundary. */
export function AudioClip({startPx, endPx, viewportWidth, move, start, end, contentClassName, children, style, ...props}: HTMLAttributes<HTMLDivElement> & {
  startPx: number;
  endPx: number;
  viewportWidth: number;
  move: Control;
  start?: Control;
  end?: Control;
  contentClassName?: string;
}) {
  const left = Math.max(0, startPx), right = Math.min(viewportWidth, endPx);
  if (right <= left) return null;
  const clippedStart = startPx < 0, clippedEnd = endPx > viewportWidth;
  return <div {...props} data-slot="audio-clip" data-clipped-start={clippedStart || undefined} data-clipped-end={clippedEnd || undefined}
    style={{...style, left, width: right - left, height: audioClipHeight, '--audio-clip-left': `${left}px`} as CSSProperties}>
    <span data-slot="audio-clip-frame" aria-hidden="true"/>
    <button type="button" {...move} data-slot="audio-clip-move"/>
    <div data-slot="audio-clip-content" className={contentClassName}>{children}</div>
    {start && !clippedStart && <button type="button" {...start} data-slot="audio-clip-edge" data-edge="start"/>}
    {end && !clippedEnd && <button type="button" {...end} data-slot="audio-clip-edge" data-edge="end"/>}
  </div>;
}
