import { useStudioScope, inStudioScope } from './scope.js';
import { useEffect, useRef, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';
import { stepTimelineFrame, timelineClientToPixel, timelinePixelToTime, timelineTimeToPixel, type TimelineOperation, type TimelineState } from './timeline.js';
import { matchingShortcut, studioShortcutKey, timelineStepShortcut, timelineZoomShortcut, useStudioShortcutBindings } from './shortcut-bindings.js';

const edgeWidth = (width: number) => Math.min(48, width / 4);
export function timelineEdgeScrollDelta(view: TimelineState, pixel: number, elapsedMs: number) {
  const edge = edgeWidth(view.width);
  const proximity = pixel < edge ? -(edge - pixel) / edge : pixel > view.width - edge ? (pixel - view.width + edge) / edge : 0;
  if (!proximity || view.duration * view.pixelsPerSecond <= view.width) return 0;
  const speed = 80 + 720 * Math.min(1, Math.abs(proximity)) ** 2;
  return Math.sign(proximity) * speed * Math.min(32, elapsedMs) / 1000;
}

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
  const gesture = useRef<{ pointer: number; element: HTMLElement; startX: number; clientX: number; scroll: number; dragging: boolean; frame?: number; lastFrame?: number } | null>(null);
  const latest = useRef({view, locked, seek, operation});
  const previousScroll = useRef(view.scroll);
  latest.current = {view, locked, seek, operation};
  if (previousScroll.current !== view.scroll) {
    if (gesture.current) gesture.current.scroll = view.scroll;
    previousScroll.current = view.scroll;
  }
  const stopFrame = (active: NonNullable<typeof gesture.current>) => {
    if (active.frame !== undefined) cancelAnimationFrame(active.frame);
    active.frame = undefined;
    active.lastFrame = undefined;
  };
  const studioScope = useStudioScope();
  const cancel = () => {
    const active = gesture.current;
    gesture.current = null;
    if (active) stopFrame(active);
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
  const scrollFrame = (now: number) => {
    const active = gesture.current;
    if (!active) return;
    active.frame = undefined;
    const {view,locked,operation,seek} = latest.current;
    const bounds = coordinateElement.current?.getBoundingClientRect();
    if (locked || !operation || !active.dragging || !bounds?.width || timelineOverlayOpen(active.element)) { stopFrame(active); return; }
    const pixel = timelineClientToPixel(view,active.clientX,bounds);
    const delta = timelineEdgeScrollDelta(view,pixel,active.lastFrame === undefined ? 16 : now-active.lastFrame);
    const nextScroll = Math.max(0,Math.min(view.duration*view.pixelsPerSecond-view.width,active.scroll+delta));
    if (Math.abs(nextScroll-active.scroll) <= .01) { stopFrame(active); return; }
    operation({type:'scroll',delta:nextScroll-active.scroll});
    if (gesture.current !== active) return;
    active.scroll = nextScroll;
    seek(timelinePixelToTime({...view,scroll:nextScroll},Math.max(0,Math.min(view.width,pixel))));
    active.lastFrame = now;
    active.frame = requestAnimationFrame(scrollFrame);
  };
  const scrubHandlers = {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if(locked || event.button!==0 || timelineOverlayOpen(event.currentTarget)) return;
      event.preventDefault();
      focusElement.current?.focus({preventScroll:true});
      gesture.current={pointer:event.pointerId,element:event.currentTarget,startX:event.clientX,clientX:event.clientX,scroll:latest.current.view.scroll,dragging:false};
      event.currentTarget.setPointerCapture(event.pointerId);
      seekAt(event.clientX);
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      const active = gesture.current;
      if(active?.pointer!==event.pointerId) return;
      active.clientX=event.clientX;
      active.dragging ||= Math.abs(event.clientX-active.startX)>2;
      seekAt(event.clientX,active.scroll);
      const bounds=coordinateElement.current?.getBoundingClientRect(),view=latest.current.view;
      const pixel=bounds?.width ? timelineClientToPixel(view,event.clientX,bounds) : view.width/2;
      const atEdge=active.dragging && latest.current.operation && timelineEdgeScrollDelta(view,pixel,16)!==0;
      if(!atEdge) stopFrame(active);
      else if(active.frame===undefined) active.frame=requestAnimationFrame(scrollFrame);
    },
    onPointerUp(event: PointerEvent<HTMLElement>) {
      if(gesture.current?.pointer!==event.pointerId) return;
      seekAt(event.clientX,gesture.current.scroll); cancel();
    },
    onPointerCancel: cancel,
    onLostPointerCapture() { const active=gesture.current;gesture.current=null;if(active)stopFrame(active); },
  };
  return { seekAt, keyNavigation, scrubHandlers, cancel };
}
