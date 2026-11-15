import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { TimelineRow } from './timeline-rows.js';

const defaults = { layer: 46, property: 34, retime: 88 };
type Viewport = { top: number; height: number };
type RowWindow = { start: number; end: number; height: number; retained?: readonly { start: number; end: number }[] };
const fullWindow: RowWindow = { start: 0, end: Infinity, height: 0 };

function bufferedWindow(view: Viewport, total: number, direction: number, distance: number): RowWindow {
  if (!view.height) return fullWindow;
  const base = Math.max(180, view.height * 1.5);
  const ahead = Math.min(Math.max(base, view.height * 4), Math.max(base, distance));
  return {
    start: Math.max(0, view.top - (direction < 0 ? ahead : base)),
    end: Math.min(total, view.top + view.height + (direction > 0 ? ahead : base)),
    height: view.height,
  };
}
function upperBound(values: readonly number[], value: number) {
  let left = 0, right = values.length;
  while (left < right) { const mid = (left + right) >>> 1; if (values[mid] <= value) left = mid + 1; else right = mid; }
  return left;
}
function covers(window: RowWindow, view: Viewport, total: number) {
  const bottom = Math.min(total, view.top + view.height);
  return window.start <= view.top && window.end >= bottom ||
    Boolean(window.retained?.some(range => range.start <= view.top && range.end >= bottom));
}

/** Preserve every logical row and its scroll space; only nearby rows need DOM.
 * Pointer capture and keyboard focus keep their owning row mounted. */
export function useVirtualTimelineRows(rows: readonly TimelineRow[], retime: ReadonlySet<string> | undefined, labelsOnly: boolean) {
  const element = useRef<HTMLDivElement>(null);
  const [window, setWindow] = useState(fullWindow);
  const [heights, setHeights] = useState(defaults);
  const [focus, setFocus] = useState<string>();
  const [pointer, setPointer] = useState<string>();
  const offsets = useMemo(() => {
    const result = [0];
    for (const row of rows) result.push(result[result.length - 1] + (row.property ? heights.property : !labelsOnly && retime?.has(row.instanceId) ? heights.retime : heights.layer));
    return result;
  }, [rows, heights, retime, labelsOnly]);
  const positions = useMemo(() => new Map(rows.map((row, index) => [row.id, index])), [rows]);
  const committed = useRef({ window, total: offsets.at(-1) ?? 0 });
  const pending = useRef<RowWindow>(undefined);
  const refresh = useRef<() => void>(undefined);
  const revealRow = useRef<(start: number, end: number,nearest?:boolean) => boolean>(undefined);
  const scrollPosition = useRef<number>(undefined);
  // Only committed windows describe DOM that the native scroller can expose.
  // A pending transition must never count as prepared content.
  useLayoutEffect(() => {
    committed.current = { window, total: offsets.at(-1) ?? 0 };
    if (pending.current === window) pending.current = undefined;
  }, [window, offsets]);
  useLayoutEffect(() => {
    const node = element.current; if (!node) return;
    let scroller:HTMLElement=node;
    for(let parent=node.parentElement;parent;parent=parent.parentElement){
      if(/auto|scroll/.test(getComputedStyle(parent).overflowY)){scroller=parent;break;}
    }
    // Hiding the tracks for the graph can collapse their shared outer scroller
    // to zero. Remember live positions instead of reading after DOM is hidden.
    if(scrollPosition.current!==undefined)scroller.scrollTop=scrollPosition.current;
    scrollPosition.current=scroller.scrollTop;
    const readViewport=()=>{
      if(scroller===node)return {top:node.scrollTop,height:node.clientHeight};
      const frame=scroller.getBoundingClientRect(),content=node.getBoundingClientRect();
      const scale=(scroller.offsetHeight?frame.height/scroller.offsetHeight:1)||1;
      return {top:Math.max(0,(frame.top-content.top)/scale),height:Math.max(0,scroller.clientHeight-Math.max(0,(content.top-frame.top)/scale))};
    };
    let sample: { top: number; time: number } | undefined;
    let wheelTarget: { scroll: number; top: number; time: number } | undefined;
    let wheelSerial = 0;
    const fill = (scrolling: boolean) => {
      const view = readViewport(), { window: current, total } = committed.current;
      view.top = Math.max(0, Math.min(view.top, total - view.height));
      const now = performance.now(), delta = sample ? view.top - sample.top : 0;
      if (wheelTarget && (Math.abs(scroller.scrollTop - wheelTarget.scroll) <= 1 || now - wheelTarget.time > 120)) wheelTarget = undefined;
      const elapsed = sample ? Math.max(16, now - sample.time) : 16;
      const direction = scrolling ? Math.sign(delta) : 0;
      const distance = scrolling ? Math.abs(delta) / elapsed * 120 : 0;
      sample = { top: view.top, time: now };
      const bottom = Math.min(total, view.top + view.height);
      const reserve = Math.max(view.height * .5, Math.min(view.height * 2, distance * .5));
      const before = Math.max(0, view.top - (direction < 0 ? reserve : view.height * .5));
      const after = Math.min(total, bottom + (direction > 0 ? reserve : view.height * .5));
      const covered = covers(current, view, total);
      const prepared = pending.current ?? current;
      // Native scrolling may acknowledge an earlier wheel while a newer one
      // is in flight. Keep both destinations until the latest is confirmed.
      if (wheelTarget && current.height === view.height && covered) return;
      if (current.height === view.height && covered && prepared.height === view.height && prepared.start <= before && prepared.end >= after) {
        if (scrolling && prepared.retained) {
          const next = { ...prepared, retained: undefined };
          pending.current = next;
          startTransition(() => setWindow(next));
        }
        return;
      }
      const next = bufferedWindow(view, total, direction, distance);
      if (!scrolling) { pending.current = next; setWindow(next); return; }
      if (view.height && !covered) {
        // A scrollbar jump can skip every prefetched row. Fill the visible
        // destination before yielding; prepare the larger buffer afterwards.
        const pad = Math.max(defaults.layer, view.height * .5);
        pending.current = undefined;
        flushSync(() => setWindow({ start: Math.max(0, view.top - pad), end: Math.min(total, bottom + pad), height: view.height }));
      }
      // Keep the existing rows usable while preparing the next buffer. Newer
      // scroll destinations supersede queued work through the same state slot.
      pending.current = next;
      startTransition(() => setWindow(next));
    };
    const update = () => {
      const style = getComputedStyle(node);
      const next = {
        layer: parseFloat(style.getPropertyValue('--timeline-layer-height')) || defaults.layer,
        property: parseFloat(style.getPropertyValue('--timeline-property-height')) || defaults.property,
        retime: parseFloat(style.getPropertyValue('--timeline-retime-height')) || defaults.retime,
      };
      setHeights(previous => Object.keys(next).every(key => next[key as keyof typeof next] === previous[key as keyof typeof next]) ? previous : next);
      fill(false);
    };
    refresh.current = update;
    revealRow.current = (start, end,nearest=false) => {
      const view = readViewport();
      if (!view.height) return false;
      if(nearest&&start>=view.top&&end<=view.top+view.height)return true;
      const delta=nearest?(start<view.top?start-view.top:end-view.top-view.height):start-view.top-(view.height-(end-start))/2;
      const top = scroller.scrollTop + delta;
      scroller.scrollTop = Math.max(0, Math.min(top, scroller.scrollHeight - scroller.clientHeight));
      scrollPosition.current=scroller.scrollTop;
      sample = undefined; wheelTarget = undefined; pending.current = undefined;
      // Prepare the destination from logical offsets even when its row has no
      // DOM yet. A later native scroll event only acknowledges this position.
      fill(false);
      return true;
    };
    update();
    const observer = new ResizeObserver(update); observer.observe(node);if(scroller!==node)observer.observe(scroller);
    const scroll = () => { scrollPosition.current=scroller.scrollTop;fill(true); };
    const prepareScroll = (event: WheelEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.deltaX || !event.deltaY) return;
      if (event.target instanceof Element && event.target.closest('.studio-timeline-scrollbar')) return;
      const view = readViewport(), { window: current, total } = committed.current;
      if (!view.height) return;
      view.top = Math.max(0, Math.min(view.top, total - view.height));
      const unit = event.deltaMode === 2 ? scroller.clientHeight : event.deltaMode === 1 ? parseFloat(getComputedStyle(scroller).lineHeight) || 16 : 1;
      const delta = event.deltaY * unit;
      const now = performance.now(), actual = scroller.scrollTop;
      const previous = wheelTarget && now - wheelTarget.time <= 120 ? wheelTarget : undefined;
      const target = Math.max(0, Math.min((previous?.scroll ?? actual) + delta, scroller.scrollHeight - scroller.clientHeight));
      const destination = { ...view, top: Math.max(0, Math.min(view.top + target - actual, total - view.height)) };
      wheelTarget = { scroll: target, top: destination.top, time: now };
      const serial = ++wheelSerial;
      queueMicrotask(() => { if (event.defaultPrevented && wheelSerial === serial) wheelTarget = undefined; });
      if (covers(current, destination, total) && covers(pending.current ?? current, destination, total)) return;
      const pad = Math.max(defaults.layer, view.height * .5);
      const retained = [view.top, ...(previous ? [previous.top] : [])].map(top => ({ start: Math.max(0, top - pad), end: Math.min(total, top + view.height + pad) }));
      pending.current = undefined;
      // Wheel scrolling can be composited before the scroll event reaches JS.
      // Prepare its destination during dispatch and retain the current screen
      // until scrolling confirms where the browser actually moved.
      flushSync(() => setWindow({ start: Math.max(0, destination.top - pad), end: Math.min(total, destination.top + view.height + pad), height: view.height, retained }));
      const next = { ...bufferedWindow(destination, total, Math.sign(delta), Math.abs(delta) * 2), retained };
      pending.current = next;
      startTransition(() => setWindow(next));
    };
    scroller.addEventListener('scroll', scroll, { passive: true });
    scroller.addEventListener('wheel', prepareScroll, { capture: true, passive: false });
    return () => { refresh.current = undefined; revealRow.current = undefined; observer.disconnect(); scroller.removeEventListener('scroll', scroll); scroller.removeEventListener('wheel', prepareScroll, true); };
  }, []);
  useLayoutEffect(() => { refresh.current?.(); }, [offsets]);
  const indexes = useMemo(() => {
    // Zero-height surfaces (including hidden panes) retain their complete model.
    const visible = new Set<number>();
    const include = (start: number, end: number) => {
      const first = window.height ? Math.max(0, upperBound(offsets, start) - 1) : 0;
      const last = window.height ? Math.min(rows.length, upperBound(offsets, end)) : rows.length;
      for (let index = first; index < last; index++) visible.add(index);
    };
    include(window.start, window.end);
    for (const range of window.retained ?? []) include(range.start, range.end);
    for (const id of [focus, pointer]) { const index = id && positions.get(id); if (typeof index === 'number') visible.add(index); }
    return [...visible].sort((a, b) => a - b);
  }, [offsets, rows.length, window, positions, focus, pointer]);
  useEffect(() => { if (focus && !positions.has(focus)) setFocus(undefined); if (pointer && !positions.has(pointer)) setPointer(undefined); }, [positions, focus, pointer]);
  const rowId = (target: EventTarget | null) => target instanceof Element ? target.closest<HTMLElement>('[data-timeline-row-id]')?.dataset.timelineRowId : undefined;
  const reveal = useCallback((id: string,nearest=false) => {
    const index = positions.get(id);
    return index === undefined ? false : revealRow.current?.(offsets[index], offsets[index + 1],nearest) ?? false;
  }, [positions, offsets]);
  return { element, offsets, heights, indexes, reveal,
    pointerStart: (target: EventTarget | null) => setPointer(rowId(target)),
    pointerEnd: () => setPointer(undefined),
    focus: (target: EventTarget | null) => setFocus(rowId(target)),
    blur: () => queueMicrotask(() => setFocus(rowId(element.current?.ownerDocument.activeElement ?? null))),
  };
}
