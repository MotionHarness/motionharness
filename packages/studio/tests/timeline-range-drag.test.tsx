// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { defineComponent, defineComposition, discoverComposition, field } from '@motionharness/sdk';
import { createCompositionDocument, type CompositionDocument } from '@motionharness/core/composition';
import { useTimelineRanges } from '../src/components/timeline/TimelineRanges.js';
import { createTimelineState } from '../src/studio/timeline.js';

let frames: Map<number, FrameRequestCallback>, nextFrame: number;
beforeEach(() => {
  frames = new Map(); nextFrame = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++nextFrame, callback); return nextFrame; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
});
afterEach(() => { cleanup(); document.body.replaceChildren();vi.unstubAllGlobals(); });
const flush = () => act(() => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback(16)); });
function fixture(commit = vi.fn(async () => {})) {
  const child = defineComponent({ id: 'drag-child', parameters: { x: field.number({ label: 'X', default: 1 }) }, component: () => null });
  const root = defineComponent({ id: 'drag-root', parameters: { child: field.component({ label: 'Child', component: child, timing: { start: 1, duration: 2 } }) }, component: () => null });
  const schema = discoverComposition(defineComposition({ id: 'drag', component: root, width: 200, height: 100, fps: 30, duration: 5 }));
  const document = createCompositionDocument(schema), preview = vi.fn(), select = vi.fn();
  const id = (document.instances[document.rootInstanceId].values.child as { $instance: string }).$instance;
  const options = { document, schema, view: createTimelineState({ duration: 5, fps: 30, width: 200, pixelsPerSecond: 100 }), context: 'first', locked: false, commit, preview, select };
  const hook = renderHook(props => useTimelineRanges(props), { initialProps: options });
  const target=globalThis.document.createElement('button');globalThis.document.body.append(target);
  Object.assign(target,{focus:vi.fn(),closest:(selector:string)=>selector==='.studio-timeline-lane'?({getBoundingClientRect:()=>({width:200})}):null,setPointerCapture:vi.fn(),hasPointerCapture:()=>false});
  const event = (clientX: number) => ({ button: 0, pointerId: 1, clientX, currentTarget: target, preventDefault() {}, stopPropagation() {} }) as unknown as ReactPointerEvent<HTMLButtonElement>;
  const down = () => act(() => hook.result.current.handlers(id, 'move').onPointerDown(event(100)));
  const pointer=(type:string,x:number,pointerId=1)=>act(()=>{const e=new MouseEvent(type,{clientX:x,bubbles:true});Object.defineProperty(e,'pointerId',{value:pointerId});window.dispatchEvent(e);});
  const move = (x: number) => pointer('pointermove',x);
  const up = (x: number) => pointer('pointerup',x);
  return { hook, options, document, schema, id, preview, commit, select, down, move, up, pointer, target };
}

it('previews the latest position once per frame without cloning unchanged animation data', () => {
  const { hook, document, id, preview, select, down, move } = fixture();
  down(); expect(select).toHaveBeenCalledExactlyOnceWith(id);
  for (const x of [104, 112, 128]) move(x);
  expect(preview).not.toHaveBeenCalled(); expect(frames.size).toBe(1);
  flush(); expect(preview).toHaveBeenCalledOnce();
  const draft: CompositionDocument = preview.mock.calls[0][0];
  expect(draft.instances[id].timing).toEqual({ start: 1.28, duration: 2 });
  expect(draft.instances[document.rootInstanceId]).toBe(document.instances[document.rootInstanceId]);
  expect(draft.instances[id].values).toBe(document.instances[id].values);
  expect(document.instances[id].timing).toEqual({ start: 1, duration: 2 });
  move(128); flush(); expect(preview).toHaveBeenCalledOnce();
  // Returning inside the click threshold must still restore the live preview.
  move(100); flush(); expect(hook.result.current.shown.instances[id].timing.start).toBe(1);
});

it('uses release coordinates before the queued frame, holds the final preview and commits once', async () => {
  let resolve!: () => void;
  const commit = vi.fn(() => new Promise<void>(done => { resolve = done; }));
  const { hook, options, document, id, preview, down, move, up } = fixture(commit);
  down(); move(120); up(150);
  expect(frames.size).toBe(0);
  expect(commit).toHaveBeenCalledExactlyOnceWith(id, { start: 1.5, duration: 2 }, document.revision);
  expect(preview).toHaveBeenCalledOnce();
  expect(hook.result.current.shown.instances[id].timing.start).toBe(1.5);
  flush(); expect(preview).toHaveBeenCalledOnce();
  await act(async () => resolve());
  expect(hook.result.current.pending).toBe(true);
  expect(hook.result.current.shown.instances[id].timing.start).toBe(1.5);
  act(()=>window.dispatchEvent(new Event('blur')));
  act(()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'})));
  hook.rerender({...options,document:structuredClone(document),schema:structuredClone(options.schema)});
  expect(hook.result.current.shown.instances[id].timing.start).toBe(1.5);
  const saved={...document,revision:document.revision+1,instances:{...document.instances,[id]:{...document.instances[id],timing:{start:1.5,duration:2}}}};
  hook.rerender({...options,document:saved});
  await waitFor(()=>expect(hook.result.current.pending).toBe(false));
  expect(preview).toHaveBeenLastCalledWith(undefined);expect(hook.result.current.shown).toBe(saved);
});

it.each(['escape', 'blur', 'pointer cancel', 'context', 'document', 'lock', 'unmount'] as const)('drops a queued drag on %s', reason => {
  const { hook, options, preview, commit, down, move, up, pointer } = fixture();
  down(); move(120);
  if (reason === 'escape') act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
  if (reason === 'blur') act(() => window.dispatchEvent(new Event('blur')));
  if(reason==='pointer cancel')pointer('pointercancel',120);
  if (reason === 'context') hook.rerender({ ...options, context: 'second' });
  if (reason === 'document') hook.rerender({ ...options, document: {...options.document,revision:options.document.revision+1} });
  if (reason === 'lock') hook.rerender({ ...options, locked: true });
  if (reason === 'unmount') hook.unmount();
  expect(frames.size).toBe(0); flush();
  if (reason !== 'unmount') up(140);
  expect(preview).not.toHaveBeenCalled(); expect(commit).not.toHaveBeenCalled();
});

it('clears an already published preview on cancellation without saving or publishing a queued move', () => {
  const { hook, document, preview, commit, down, move, up } = fixture();
  down(); move(120); flush(); move(140);
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
  flush(); up(160);
  expect(preview).toHaveBeenCalledTimes(2); expect(preview).toHaveBeenLastCalledWith(undefined);
  expect(commit).not.toHaveBeenCalled(); expect(hook.result.current.shown).toBe(document);
});

it('keeps an inherited duration when a moved clip returns to its original position', () => {
  const {hook,options,document,id,commit,down,move,up}=fixture();
  const inherited={...document,instances:{...document.instances,[id]:{...document.instances[id],timing:{start:1}}}};
  hook.rerender({...options,document:inherited});
  down();move(150);flush();
  expect(hook.result.current.shown.instances[id].timing.start).toBe(1.5);
  move(100);flush();up(100);
  expect(commit).not.toHaveBeenCalled();
  expect(hook.result.current.shown).toBe(inherited);
  expect(inherited.instances[id].timing).toEqual({start:1});
});

it('commits once after lost capture and bar removal, using the final window pointerup', async()=>{
  const {id,commit,target,down,move,up,pointer}=fixture();
  down();move(120);flush();
  act(()=>target.dispatchEvent(new Event('lostpointercapture',{bubbles:true})));
  target.remove();move(-250);flush();
  pointer('pointerup',700,2);expect(commit).not.toHaveBeenCalled();
  up(-300);up(-300);
  expect(commit).toHaveBeenCalledExactlyOnceWith(id,{start:-3,duration:2},0);
  await act(async()=>{});
});

it('keeps a gesture across a same-version document and schema refresh',()=>{
  const {hook,options,commit,down,move,up}=fixture();
  down();move(120);flush();
  hook.rerender({...options,document:structuredClone(options.document),schema:structuredClone(options.schema)});
  up(150);expect(commit).toHaveBeenCalledOnce();
});

it('shows the accepted document while the commit promise is still completing',async()=>{
  let resolve!:()=>void;const commit=vi.fn(()=>new Promise<void>(done=>resolve=done));
  const {hook,options,id,document,down,move,up}=fixture(commit);
  down();move(150);up(150);
  const saved={...document,revision:1,instances:{...document.instances,[id]:{...document.instances[id],timing:{start:1.5,duration:2}}}};
  hook.rerender({...options,document:saved});
  expect(hook.result.current.shown).toBe(saved);expect(hook.result.current.pending).toBe(true);
  down();move(180);up(180);expect(commit).toHaveBeenCalledOnce();
  await act(async()=>resolve());
  expect(hook.result.current.pending).toBe(false);expect(hook.result.current.shown).toBe(saved);
});

it('rolls back a failed save, reports it and allows the next gesture',async()=>{
  const commit=vi.fn(async()=>{throw new Error('version conflict');});
  const {hook,document,down,move,up}=fixture(commit);
  down();move(150);up(150);await act(async()=>{});
  expect(hook.result.current.error).toBe('version conflict');
  expect(hook.result.current.shown).toBe(document);expect(hook.result.current.pending).toBe(false);
  down();move(180);up(180);await act(async()=>{});expect(commit).toHaveBeenCalledTimes(2);
});
