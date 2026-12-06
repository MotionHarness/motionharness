import { useLayoutEffect, useRef, type RefObject } from 'react';
import { timelineClientToPixel, timelinePixelToTime, type TimelineOperation, type TimelineState } from './timeline.js';

export function timelineEdgeScrollDelta(view: TimelineState, pixel: number, elapsedMs: number) {
  const edge = Math.min(48, view.width / 4);
  const proximity = pixel < edge ? -(edge - pixel) / edge : pixel > view.width - edge ? (pixel - view.width + edge) / edge : 0;
  if (!proximity || view.duration * view.pixelsPerSecond <= view.width) return 0;
  const speed = 80 + 720 * Math.min(1, Math.abs(proximity)) ** 2;
  return Math.sign(proximity) * speed * Math.min(32, elapsedMs) / 1000;
}

/** Keep a captured pointer moving through project time as the viewport scrolls. */
export function useTimelineEdgeScroll(options: {
  view: TimelineState | undefined;
  coordinateElement: RefObject<HTMLElement | null>;
  operation?(operation: Extract<TimelineOperation, {type:'scroll'}>): void;
  blocked?(element: HTMLElement): boolean;
  onScroll(time: number): void;
}) {
  const latest = useRef(options);
  latest.current = options;
  const viewScroll = options.view?.scroll;
  const position = useRef({ viewScroll, offset: viewScroll });
  // Use the dispatched offset until the next view arrives.
  if (position.current.viewScroll !== viewScroll) position.current = { viewScroll, offset: viewScroll };
  const loop = useRef<{clientX: number; frame?: number; lastFrame?: number}>({clientX:0});
  const stop = () => {
    const active = loop.current;
    if (active.frame !== undefined) cancelAnimationFrame(active.frame);
    active.frame = undefined;
    active.lastFrame = undefined;
  };
  useLayoutEffect(() => stop, []);

  const viewport = () => {
    const {view,coordinateElement,operation,blocked,onScroll} = latest.current;
    const element = coordinateElement.current;
    if (!view || !element || !operation || blocked?.(element)) return;
    const bounds = element.getBoundingClientRect();
    if (bounds.width) return {view,operation,onScroll,pixel:timelineClientToPixel(view,loop.current.clientX,bounds)};
  };
  const advance = (now: number) => {
    const active = loop.current, target = viewport();
    active.frame = undefined;
    if (!target) { stop(); return; }
    const {view,pixel,operation,onScroll} = target;
    const scroll = position.current.offset ?? view.scroll;
    const delta = timelineEdgeScrollDelta(view,pixel,active.lastFrame === undefined ? 16 : now-active.lastFrame);
    const next = Math.max(0,Math.min(view.duration*view.pixelsPerSecond-view.width,scroll+delta));
    if (Math.abs(next-scroll) <= .01) { stop(); return; }
    position.current.offset = next;
    active.lastFrame = now;
    active.frame = requestAnimationFrame(advance);
    operation({type:'scroll',delta:next-scroll});
    if (active.frame !== undefined) {
      onScroll(timelinePixelToTime({...view,scroll:next},Math.max(0,Math.min(view.width,pixel))));
    }
  };
  const update = (clientX: number) => {
    const active = loop.current;
    active.clientX = clientX;
    const target = viewport();
    if (!target || !timelineEdgeScrollDelta(target.view,target.pixel,16)) stop();
    else active.frame ??= requestAnimationFrame(advance);
  };
  return { update, stop, readScroll: () => position.current.offset };
}
