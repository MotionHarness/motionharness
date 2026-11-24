// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { applyTimelineOperation, createTimelineState, type TimelineOperation, type TimelineState } from '../src/studio/timeline.js';
import { timelineEdgeScrollDelta } from '../src/studio/useTimelineEdgeScroll.js';
import { useTimelineNavigation } from '../src/studio/useTimelineNavigation.js';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('scrolls and seeks continuously while a captured playhead drag rests at either edge', () => {
  let nextFrame = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { const id = ++nextFrame; frames.set(id,callback); return id; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id); });
  vi.stubGlobal('PointerEvent', class extends MouseEvent { pointerId = 1; });
  const seek = vi.fn(), operations: TimelineOperation[] = [];
  let readView: () => TimelineState = () => { throw new Error('not mounted'); };
  function Harness() {
    const [view,setView] = useState(() => createTimelineState({duration:10,fps:30,width:200,pixelsPerSecond:100}));
    const ruler = useRef<HTMLDivElement>(null);
    readView = () => view;
    const navigation = useTimelineNavigation({view,locked:false,coordinateElement:ruler,seek,operation:op=>{
      operations.push(op);
      setView(current=>applyTimelineOperation(current,op));
    }});
    return <div ref={ruler} {...navigation.scrubHandlers}/>;
  }
  const ui = render(<Harness/>), ruler = ui.container.firstElementChild as HTMLDivElement;
  ruler.getBoundingClientRect = () => ({left:0,width:200} as DOMRect);
  Object.assign(ruler,{setPointerCapture:vi.fn(),hasPointerCapture:()=>true,releasePointerCapture:vi.fn()});
  const step = (time: number) => act(() => { const pending=[...frames.values()];frames.clear();pending.forEach(callback=>callback(time)); });

  fireEvent.pointerDown(ruler,{button:0,clientX:100});
  fireEvent.pointerMove(ruler,{clientX:195});
  step(16); step(32); step(48);
  expect(readView().scroll).toBeGreaterThan(0);
  expect(seek).toHaveBeenLastCalledWith((readView().scroll+195)/100);
  expect(operations.filter(op=>op.type==='scroll').length).toBeGreaterThan(1);

  fireEvent.pointerMove(ruler,{clientX:100});
  expect(frames.size).toBe(0);
  fireEvent.pointerMove(ruler,{clientX:5});
  const beforeLeft=readView().scroll;
  step(64);
  expect(readView().scroll).toBeLessThan(beforeLeft);
  fireEvent.pointerUp(ruler,{clientX:5});
  expect(frames.size).toBe(0);
  expect(ruler.releasePointerCapture).toHaveBeenCalledWith(1);
  const afterRelease=readView().scroll;
  step(80);
  expect(readView().scroll).toBe(afterRelease);

  fireEvent.pointerDown(ruler,{button:0,clientX:100});
  fireEvent.pointerMove(ruler,{clientX:195});
  expect(frames.size).toBe(1);
  fireEvent.blur(window);
  expect(frames.size).toBe(0);
  step(96);
  expect(readView().scroll).toBe(afterRelease);
});

it('only scrolls a zoomed timeline when the pointer enters an edge zone', () => {
  const fitted=createTimelineState({duration:10,fps:30,width:200});
  expect(timelineEdgeScrollDelta(fitted,200,16)).toBe(0);
  const zoomed=createTimelineState({duration:10,fps:30,width:200,pixelsPerSecond:100});
  expect(timelineEdgeScrollDelta(zoomed,100,16)).toBe(0);
  expect(timelineEdgeScrollDelta(zoomed,195,16)).toBeGreaterThan(0);
  expect(timelineEdgeScrollDelta({...zoomed,scroll:200},5,16)).toBeLessThan(0);
});
