import { useStudioScope, inStudioScope } from './scope.js';
import { useEffect, useRef, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';
import { stepTimelineFrame, timelineClientToPixel, timelinePixelToTime, timelineTimeToPixel, type TimelineOperation, type TimelineState } from './timeline.js';
import { matchingShortcut, studioShortcutKey, timelineStepShortcut, timelineZoomShortcut, useStudioShortcutBindings } from './shortcut-bindings.js';
import { useTimelineEdgeScroll } from './useTimelineEdgeScroll.js';

export function timelineOverlayOpen(document: ParentNode) {
  const scope = document instanceof Element ? document.closest('[data-mh-studio]') ?? document.ownerDocument : document;
  // Non-modal dialogs leave background selection and navigation active.
  return Boolean(scope.querySelector('[role="dialog"][data-state="open"]:not([aria-modal="false"]),[role="menu"][data-state="open"],[role="listbox"][data-state="open"]'));
}

export function timelineKeyZoom(view: TimelineState, direction: 'in' | 'out' | 'fit'): Extract<TimelineOperation, {type:'zoom'|'fit'}> {
  if (direction === 'fit') return {type:'fit'};
  const pixel = timelineTimeToPixel(view, view.time);
  return {type:'zoom', pixelsPerSecond:view.pixelsPerSecond*(direction==='in'?1.25:1/1.25),
    anchorPixel:pixel>=0&&pixel<=view.width?pixel:view.width/2};
}

export function useTimelinePositionKeys({view, locked, seek, operation}: {
  view: TimelineState; locked: boolean; seek(time: number): void; operation?(operation: TimelineOperation): void;
}) {
  const bindings = useStudioShortcutBindings();
  return (event: KeyboardEvent<HTMLElement>) => {
    if (locked || event.defaultPrevented) return;
    const chord = studioShortcutKey(event.nativeEvent);
    const direction = timelineStepShortcut(chord, bindings);
    const time = matchingShortcut(chord,'jumpStart',bindings) ? 0
      : matchingShortcut(chord,'jumpEnd',bindings) ? view.duration : undefined;
    const zoom = operation && timelineZoomShortcut(chord, bindings);
    if ((direction === undefined && time === undefined && !zoom) || timelineOverlayOpen(event.currentTarget)) return;
    event.preventDefault();
    if (direction !== undefined) {
      if (operation) operation({type:'step',direction});
      else seek(stepTimelineFrame(view,direction));
    } else if (time !== undefined) seek(time);
    else if (zoom) operation?.(timelineKeyZoom(view,zoom));
  };
}

/** Shared seek, capture and keyboard routing for both timeline presentations. */
export function useTimelineNavigation({ view, locked, coordinateElement, focusElement = coordinateElement, contextKey, seek, operation }: {
  view: TimelineState; locked: boolean; coordinateElement: RefObject<HTMLElement | null>;
  focusElement?: RefObject<HTMLElement | null>; contextKey?: unknown;
  seek(time: number): void; operation?(operation: TimelineOperation): void;
}) {
  const keyNavigation = useTimelinePositionKeys({view,locked,seek,operation});
  const gesture = useRef<{ pointer: number; element: HTMLElement; startX: number; dragging: boolean } | null>(null);
  const latest = useRef({view,locked,seek});
  latest.current = {view,locked,seek};
  const edgeScroll = useTimelineEdgeScroll({
    view,coordinateElement,operation:locked?undefined:operation,blocked:timelineOverlayOpen,
    onScroll:time=>latest.current.seek(time),
  });
  const studioScope = useStudioScope();
  const cancel = () => {
    const active = gesture.current;
    gesture.current = null;
    edgeScroll.stop();
    if(active?.element.hasPointerCapture(active.pointer)) active.element.releasePointerCapture(active.pointer);
  };
  useEffect(() => { cancel(); }, [locked, contextKey]);
  useEffect(() => {
    const escape = (event: globalThis.KeyboardEvent) => { if (!inStudioScope(studioScope, event)) return; if(event.key==='Escape' && !event.isComposing) cancel(); };
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', escape);
    return () => { cancel(); window.removeEventListener('blur',cancel); window.removeEventListener('keydown',escape); };
  }, []);
  const seekAt = (clientX: number, scroll = latest.current.view.scroll) => {
    const element = coordinateElement.current, bounds = element?.getBoundingClientRect();
    const {view,locked,seek} = latest.current;
    if(locked || !element || !bounds?.width || timelineOverlayOpen(element)) return;
    // The same continuous project-time mapping as PRO, independent of CSS scaling.
    seek(timelinePixelToTime({...view,scroll},timelineClientToPixel(view,clientX,bounds)));
  };
  const scrubHandlers = {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if(locked || event.button!==0 || timelineOverlayOpen(event.currentTarget)) return;
      event.preventDefault();
      focusElement.current?.focus({preventScroll:true});
      gesture.current={pointer:event.pointerId,element:event.currentTarget,startX:event.clientX,dragging:false};
      event.currentTarget.setPointerCapture(event.pointerId);
      seekAt(event.clientX);
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      const active = gesture.current;
      if(active?.pointer!==event.pointerId) return;
      active.dragging ||= Math.abs(event.clientX-active.startX)>2;
      seekAt(event.clientX,edgeScroll.readScroll());
      if(active.dragging) edgeScroll.update(event.clientX);
    },
    onPointerUp(event: PointerEvent<HTMLElement>) {
      if(gesture.current?.pointer!==event.pointerId) return;
      seekAt(event.clientX,edgeScroll.readScroll()); cancel();
    },
    onPointerCancel: cancel,
    onLostPointerCapture() { gesture.current=null;edgeScroll.stop(); },
  };
  return { seekAt, keyNavigation, scrubHandlers, cancel };
}
