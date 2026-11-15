// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { useMhRenderPixelRatio } from '../src/graphics/resolution.js';
const scopes = vi.hoisted(() => ({ wait: async () => {} }));
vi.mock('../src/composition/frames.js', () => ({ createCompositionFrameScope: () => ({ wait: () => scopes.wait(), dispose: async () => {} }) }));
vi.mock('../src/composition/runtime.js', () => ({
  CompositionView: ({ time }: { time: number }) => <span data-ratio={useMhRenderPixelRatio()}>{time}</span>,
}));
import { CompositionSurface } from '../src/composition/surface.js';
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const input = () => ({ composition: {}, schema: {}, document: { revision: 1, settings: { width: 100, height: 50 } }, time: 0, frames: { wait: () => scopes.wait(), cleanup: () => {} } } as any);

it('keeps the displayed frame and its pixel ratio intact while preparing a higher resolution', async () => {
  scopes.wait = vi.fn().mockResolvedValueOnce(undefined);
  const frame = input(), ready = vi.fn(), failed = vi.fn();
  const view = render(<CompositionSurface doubleBuffered frame={frame} buildId="b" generation="g" draft={false} ready={ready} failed={failed} />);
  await waitFor(() => expect(ready).toHaveBeenCalledOnce());
  let complete!: () => void;
  scopes.wait = vi.fn(() => new Promise<void>(resolve => { complete = resolve; }));
  view.rerender(<CompositionSurface doubleBuffered frame={frame} buildId="b" generation="g" draft={false} drawingPixelRatio={4} ready={ready} failed={failed} />);
  await waitFor(() => expect(scopes.wait).toHaveBeenCalledOnce());
  expect(view.container.querySelector('[data-mh-preview-buffer="visible"] span')?.getAttribute('data-ratio')).toBe('1');
  expect(view.container.querySelector('[data-mh-preview-buffer="hidden"] span')?.getAttribute('data-ratio')).toBe('4');
  expect((view.container.firstElementChild as HTMLElement).style.width).toBe('100px');
  await act(async () => complete());
  expect(view.container.querySelector('[data-mh-preview-buffer="visible"] span')?.getAttribute('data-ratio')).toBe('4');
  expect((view.container.firstElementChild as HTMLElement).style.width).toBe('100px');
  expect(failed).not.toHaveBeenCalled();
});

it('reuses one visible scene by default and waits for completion before acknowledging it',async()=>{
  scopes.wait=vi.fn().mockResolvedValue(undefined);
  const frame=input(),ready=vi.fn(),failed=vi.fn();
  const at=(time:number)=><CompositionSurface frame={{...frame,time}} buildId="b" generation="g" draft={false} ready={ready} failed={failed}/>;
  const view=render(at(0));await waitFor(()=>expect(ready).toHaveBeenCalledOnce());
  const scene=view.container.querySelector('[data-mh-preview-buffer="visible"]');
  let complete!:()=>void;scopes.wait=vi.fn(()=>new Promise<void>(resolve=>{complete=resolve;}));
  view.rerender(at(1));await waitFor(()=>expect(scopes.wait).toHaveBeenCalledOnce());
  expect(view.container.querySelectorAll('[data-mh-preview-buffer]')).toHaveLength(1);
  expect(view.container.querySelector('[data-mh-preview-buffer="visible"]')).toBe(scene);
  expect(scene?.textContent).toBe('1');expect(ready).toHaveBeenCalledOnce();
  view.rerender(at(2));view.rerender(at(3));
  expect(scopes.wait).toHaveBeenCalledOnce();
  scopes.wait=vi.fn().mockResolvedValue(undefined);await act(async()=>complete());
  await waitFor(()=>expect(ready).toHaveBeenLastCalledWith(expect.objectContaining({time:3})));
  expect(view.container.querySelectorAll('[data-mh-preview-buffer]')).toHaveLength(1);expect(failed).not.toHaveBeenCalled();
});

it('never acknowledges a failed update of the single visible scene and can recover on a new target',async()=>{
  scopes.wait=vi.fn().mockResolvedValue(undefined);
  const frame=input(),ready=vi.fn(),failed=vi.fn();
  const at=(time:number,requestId=0)=><CompositionSurface requestId={requestId} frame={{...frame,time}} buildId="b" generation="g" draft={false} ready={ready} failed={failed}/>;
  const view=render(at(0));await waitFor(()=>expect(ready).toHaveBeenCalledOnce());
  scopes.wait=vi.fn().mockRejectedValue(new Error('drawing failed'));
  view.rerender(at(1));await waitFor(()=>expect(failed).toHaveBeenCalledOnce());
  expect(ready).toHaveBeenCalledOnce();view.rerender(at(1));expect(ready).toHaveBeenCalledOnce();
  scopes.wait=vi.fn().mockResolvedValue(undefined);view.rerender(at(1,2));
  await waitFor(()=>expect(ready).toHaveBeenLastCalledWith(expect.objectContaining({time:1,requestId:2})));
  expect(scopes.wait).toHaveBeenCalledOnce();view.rerender(at(2,3));
  await waitFor(()=>expect(ready).toHaveBeenLastCalledWith(expect.objectContaining({time:2})));
  expect(ready.mock.calls.map(([receipt])=>receipt.time)).toEqual([0,1,2]);
});

it('releases both old scene elements when buffering changes and rejects late completion',async()=>{
  scopes.wait=vi.fn().mockResolvedValue(undefined);
  const frame=input(),ready=vi.fn(),failed=vi.fn();
  const at=(time:number,doubleBuffered:boolean)=><CompositionSurface frame={{...frame,time}} buildId="b" generation="g" draft={false} doubleBuffered={doubleBuffered} ready={ready} failed={failed}/>;
  const view=render(at(0,true));await waitFor(()=>expect(ready).toHaveBeenCalledOnce());
  view.rerender(at(1,true));await waitFor(()=>expect(ready).toHaveBeenCalledTimes(2));
  const old=[...view.container.querySelectorAll('[data-mh-preview-buffer]')];expect(old).toHaveLength(2);
  let complete!:()=>void;scopes.wait=vi.fn(()=>new Promise<void>(resolve=>{complete=resolve;}));
  view.rerender(at(2,true));await waitFor(()=>expect(scopes.wait).toHaveBeenCalledOnce());
  const stale=complete;scopes.wait=vi.fn().mockResolvedValue(undefined);
  view.rerender(at(3,false));await waitFor(()=>expect(ready).toHaveBeenLastCalledWith(expect.objectContaining({time:3})));
  expect(old.every(element=>!element.isConnected)).toBe(true);expect(view.container.querySelectorAll('[data-mh-preview-buffer]')).toHaveLength(1);
  const count=ready.mock.calls.length;await act(async()=>stale());expect(ready).toHaveBeenCalledTimes(count);
  expect(failed).not.toHaveBeenCalled();
});

it('acknowledges repeated explicit requests without leaving an export consumer waiting', async () => {
  scopes.wait = vi.fn().mockResolvedValue(undefined);
  const frame = input(), ready = vi.fn(), failed = vi.fn();
  const at = (requestId: number) => <CompositionSurface frame={frame} buildId="b" generation="g" draft={false} requestId={requestId} ready={ready} failed={failed} />;
  const view = render(at(1));
  await waitFor(() => expect(ready).toHaveBeenLastCalledWith(expect.objectContaining({ requestId: 1 })));
  view.rerender(at(2));
  await waitFor(() => expect(ready).toHaveBeenLastCalledWith(expect.objectContaining({ requestId: 2 })));
  expect(scopes.wait).toHaveBeenCalledOnce();
  expect(failed).not.toHaveBeenCalled();
});

it('uses only drawing density and keeps display zoom outside authored geometry', async () => {
  scopes.wait = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('devicePixelRatio', 2);
  vi.stubGlobal('visualViewport', { scale: 4 });
  const ready = vi.fn();
  const view = render(<CompositionSurface frame={input()} buildId="b" generation="g" draft={false}
    drawingPixelRatio={4} ready={ready} failed={vi.fn()} />);
  await waitFor(() => expect(ready).toHaveBeenCalledOnce());
  const slot = view.container.querySelector('[data-mh-preview-buffer="visible"]') as HTMLElement;
  expect(slot.style.width).toBe('100px');
  expect(slot.style.height).toBe('50px');
  expect(slot.style.transform).toBe('');
  expect(slot.querySelector('span')?.getAttribute('data-ratio')).toBe('4');
  expect((view.container.firstElementChild as HTMLElement).style.width).toBe('100px');
});

it('does not add a compositing transform to the logical-size surface', async () => {
  scopes.wait = vi.fn().mockResolvedValue(undefined);
  const ready = vi.fn();
  const view = render(<CompositionSurface frame={input()} buildId="b" generation="g" draft={false}
    ready={ready} failed={vi.fn()} />);
  await waitFor(() => expect(ready).toHaveBeenCalledOnce());
  expect((view.container.querySelector('[data-mh-preview-buffer="visible"]') as HTMLElement).style.transform).toBe('');
});
