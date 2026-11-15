import {useEffect, useRef, type MouseEvent, type PointerEvent, type RefObject} from 'react';
import type {CompositionDocument} from '@motionharness/core/composition';
import {canvasHitInstances} from './canvas-menu.js';
import {isCanvasOverlay} from './canvas-marker-picker.js';
import {useWorkScene} from './work-runtime.js';

type Press = {x:number; y:number; pointer:number; selection:readonly string[]; version:string; dragged:boolean};
const excluded = 'input,textarea,select,[contenteditable],[data-time-marker-id]';

/** Preserve selection before the first click: ordinary pointer-down selection
 * has already hit the front layer by the time the browser emits dblclick. */
export function useCanvasDrillSelection(options: {
  stage: RefObject<HTMLDivElement | null>;
  document: CompositionDocument;
  selected: readonly string[];
  version: string;
  enabled(): boolean;
  select(id: string): void;
}) {
  const scene = useWorkScene();
  const press = useRef<Press | null>(null), pair = useRef<Press | null>(null);
  const reset = () => { press.current = pair.current = null; };
  useEffect(() => {
    const window = options.stage.current?.ownerDocument.defaultView;
    window?.addEventListener('blur', reset);
    return () => { window?.removeEventListener('blur', reset); reset(); };
  }, [options.stage]);
  const allowed = (event: MouseEvent<HTMLElement> | PointerEvent<HTMLElement>) =>
    options.enabled() && event.button === 0 && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey &&
    !isCanvasOverlay(event.target) &&
    !(event.target as Element).closest(excluded);
  return {
    reset,
    onPointerDownCapture(event: PointerEvent<HTMLDivElement>) {
      if (!allowed(event)) { reset(); return; }
      press.current = {x:event.clientX, y:event.clientY, pointer:event.pointerId, selection:[...options.selected], version:options.version, dragged:false};
    },
    onPointerMoveCapture(event: PointerEvent<HTMLDivElement>) {
      const active = press.current;
      if (active?.pointer === event.pointerId && Math.hypot(event.clientX-active.x, event.clientY-active.y) > 4) {
        active.dragged = true; pair.current = null;
      }
    },
    onClickCapture(event: MouseEvent<HTMLDivElement>) {
      if (!allowed(event) || !press.current || press.current.dragged) { pair.current = null; return; }
      // Browsers may report 3/4 for a second double-click in a rapid sequence.
      if (event.detail % 2 === 1) pair.current = {...press.current};
    },
    onDoubleClick(event: MouseEvent<HTMLDivElement>) {
      const start = pair.current, last = press.current, stage = options.stage.current;
      reset();
      if (!allowed(event) || !stage || !start || !last || last.dragged ||
          start.version !== options.version || last.version !== options.version ||
          Math.hypot(event.clientX-start.x, event.clientY-start.y) > 4) return;
      // Pointer capture may retarget the click to the stage. Use the actual
      // painted stack, not the event target, for depth ordering.
      const hits = canvasHitInstances(scene, stage, {x:event.clientX,y:event.clientY}, null, options.document).filter(id=>id!==options.document.rootInstanceId);
      if (!hits.length) return;
      const index = start.selection.length === 1 ? hits.indexOf(start.selection[0]) : -1;
      const next = hits[Math.min(Math.max(0,index)+1, hits.length-1)];
      event.preventDefault(); event.stopPropagation();
      options.select(next);
    },
  };
}
