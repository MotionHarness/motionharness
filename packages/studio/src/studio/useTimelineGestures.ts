import { useEffect, useRef, type RefObject } from 'react';
import { timelineClientToPixel, type TimelineOperation, type TimelineState } from './timeline.js';
import { timelineOverlayOpen } from './useTimelineNavigation.js';

/** Shared view-only input for Standard tracks and Pro tracks/embedded curves. */
export function useTimelineGestures({ element, coordinates, view, locked, operation, pan, beforeZoom, contextKey }: {
  element: RefObject<HTMLElement | null>; coordinates: RefObject<HTMLElement | null>;
  view: TimelineState; locked: boolean; operation?(operation: TimelineOperation): void;
  pan?(delta: number): void; beforeZoom?(): void; contextKey?: unknown;
}) {
  const latest = useRef({ view, locked, operation, pan, beforeZoom });
  latest.current = { view, locked, operation, pan, beforeZoom };
  useEffect(() => {
    const node = element.current;
    if (!node) return;
    let pinchScale: number | undefined;
    const enabled = (event: Event) => !latest.current.locked && latest.current.operation && coordinates.current &&
      !(event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable],[role="dialog"],[role="menu"]')) && !timelineOverlayOpen(node);
    const consume = (event: Event) => { event.preventDefault(); event.stopPropagation(); };
    const zoom = (scale: number, clientX: number) => {
      const current = latest.current, bounds = coordinates.current!.getBoundingClientRect();
      current.operation?.({ type: 'zoom', pixelsPerSecond: scale,
        anchorPixel: timelineClientToPixel(current.view, clientX, bounds) });
    };
    const wheel = (event: WheelEvent) => {
      if (!enabled(event)) return;
      const zooming = event.ctrlKey || event.metaKey || event.altKey;
      if (!zooming && event.target instanceof Element && event.target.closest('.studio-timeline-scrollbar')) return;
      if (!zooming && !event.shiftKey && !event.deltaX) return;
      consume(event);
      if (pinchScale !== undefined) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? node.clientHeight || 1 : 1;
      if (zooming) {
        latest.current.beforeZoom?.();
        zoom(latest.current.view.pixelsPerSecond * Math.exp(-event.deltaY * unit * .002), event.clientX);
      } else {
        const delta = (event.deltaX || event.deltaY) * unit;
        if (latest.current.pan) latest.current.pan(delta);
        else latest.current.operation?.({ type: 'scroll', delta });
      }
    };
    const start = (event: Event) => {
      if (!enabled(event)) return;
      consume(event);
      latest.current.beforeZoom?.();
      pinchScale = latest.current.view.pixelsPerSecond;
    };
    const change = (event: Event) => {
      if (pinchScale === undefined || !enabled(event)) return;
      consume(event);
      const gesture = event as Event & { scale: number; clientX: number };
      if (Number.isFinite(gesture.scale) && gesture.scale > 0 && Number.isFinite(gesture.clientX)) zoom(pinchScale * gesture.scale, gesture.clientX);
    };
    const end = () => { pinchScale = undefined; };
    const window = node.ownerDocument.defaultView!;
    node.addEventListener('wheel', wheel, { passive: false });
    node.addEventListener('gesturestart', start, { passive: false });
    node.addEventListener('gesturechange', change, { passive: false });
    window.addEventListener('gestureend', end, true);
    window.addEventListener('blur', end);
    return () => {
      node.removeEventListener('wheel', wheel);
      node.removeEventListener('gesturestart', start);
      node.removeEventListener('gesturechange', change);
      window.removeEventListener('gestureend', end, true);
      window.removeEventListener('blur', end);
    };
  }, [element, coordinates, locked, contextKey]);
}
