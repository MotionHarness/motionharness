// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CompositionViewport, type ViewportWindow } from '../src/composition/viewport-host.js';
import { startMetrics, stopMetrics } from '../src/performance.js';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const source = { entry: 'http://localhost/build/1/frame.js', styles: [], imports: {}, assets: [], assetUrl: () => '' };
const input = () => ({ source, frame: { composition: {}, schema: {}, document: { revision: 1, settings: { width: 100, height: 50 } }, time: 0, frames: { cleanup: vi.fn() } }, buildId: 'b', generation: '1', draft: false, ready: vi.fn(), failed: vi.fn() } as any);
function connect(frame: HTMLIFrameElement) {
  const bridge = { update: vi.fn(), dispose: vi.fn(async () => {}), snapshot: vi.fn() };
  (frame.contentWindow as ViewportWindow).__mhFrameConnect!(bridge);
  return bridge;
}
function ready(frame: HTMLIFrameElement, generation = '1') {
  act(() => (frame.contentWindow as ViewportWindow).__mhFrameReady!({ buildId: 'b', generation, revision: 1, time: 0, draft: false }));
}

it('defaults to one scene and replaces the realm on each buffering change without accepting retired replies',()=>{
  const props={...input(),preparing:vi.fn()},view=render(<CompositionViewport {...props}/>);
  let current=view.container.querySelector('iframe')!,bridge=connect(current);ready(current);
  expect(bridge.update).toHaveBeenLastCalledWith(expect.objectContaining({doubleBuffered:false}));
  for(const doubleBuffered of [true,false,true,false]){
    const previous=current,oldBridge=bridge;
    const stale=(previous.contentWindow as ViewportWindow).__mhFrameReady!;
    view.rerender(<CompositionViewport {...props} doubleBuffered={doubleBuffered}/>);
    const replacement=view.container.querySelector('iframe')!;
    expect(replacement).not.toBe(previous);
    expect(previous.isConnected).toBe(false);expect(oldBridge.dispose).toHaveBeenCalledOnce();
    expect(replacement.style.opacity).toBe('0');const count=props.ready.mock.calls.length;
    act(()=>stale({buildId:'b',generation:'1',revision:1,time:99,draft:false}));expect(props.ready).toHaveBeenCalledTimes(count);
    bridge=connect(replacement);expect(bridge.update).toHaveBeenLastCalledWith(expect.objectContaining({doubleBuffered}));
    ready(replacement);current=replacement;expect(view.container.querySelectorAll('iframe')).toHaveLength(1);
  }
});

it('keeps logical dimensions while mapping physical output and separately requesting drawing density', () => {
  vi.stubGlobal('devicePixelRatio', 2);
  vi.stubGlobal('visualViewport', { scale: 4 });
  const props = input(), view = render(<CompositionViewport {...props} target={{ width: 800, height: 400 }} />);
  const frame = view.container.querySelector('iframe')!;
  const bridge = connect(frame);
  expect(frame.style.width).toBe('100px'); expect(frame.style.height).toBe('50px');
  expect(frame.style.transform).toBe('scale(1, 1)');
  expect(bridge.update).toHaveBeenCalledWith(expect.objectContaining({ pixelRatio: 8 }));
  expect(frame.style.opacity).toBe('0'); ready(frame);
  expect(frame.style.opacity).toBe('1'); expect(props.ready).toHaveBeenCalledOnce();
});

it('connects viewport diagnostics to captures started after the viewport mounts', () => {
  vi.stubGlobal('__MH_PERF__', true);
  const view = render(<CompositionViewport {...input()} />);
  const frame = view.container.querySelector('iframe')!;
  const metrics = vi.fn();
  (frame.contentWindow as ViewportWindow).__mhFrameConnect!({ update: vi.fn(), dispose: vi.fn(async () => {}), snapshot: vi.fn(), metrics });
  const read = metrics.mock.calls[0][0];
  expect(read()).toBeUndefined();
  const session = startMetrics();
  expect(read()).toBe(session);
  stopMetrics(session); expect(read()).toBeUndefined();
});

it('does not connect diagnostics when the performance flag is disabled', () => {
  vi.stubGlobal('__MH_PERF__', false);
  const view = render(<CompositionViewport {...input()} />);
  const metrics = vi.fn();
  (view.container.querySelector('iframe')!.contentWindow as ViewportWindow).__mhFrameConnect!({ update: vi.fn(), dispose: vi.fn(async () => {}), snapshot: vi.fn(), metrics });
  expect(metrics).not.toHaveBeenCalled();
});

it('keeps presentation dimensions fixed when only time changes', () => {
  const props = input(), view = render(<CompositionViewport {...props} target={{ width: 400, height: 150 }} />);
  const frame = view.container.querySelector('iframe')!, bridge = connect(frame); ready(frame);
  view.rerender(<CompositionViewport {...props} frame={{ ...props.frame, time: 1 }} target={{ width: 400, height: 150 }} />);
  expect(view.container.querySelectorAll('iframe')).toHaveLength(1);
  expect(frame.style.transform).toBe('scale(4, 3)');
  expect((view.container.firstChild as HTMLElement).style.width).toBe('400px');
  expect((view.container.firstChild as HTMLElement).style.height).toBe('150px');
  expect(bridge.update).toHaveBeenLastCalledWith(expect.objectContaining({ time: 1, pixelRatio: 4 }));
});

it('changes preview drawing density without resizing the logical viewport or recreating its realm', () => {
  const props = input(), before = JSON.stringify(props.frame.document), view = render(<CompositionViewport {...props} />);
  const frame = view.container.querySelector('iframe')!, bridge = connect(frame); ready(frame);
  for (const ratio of [.5, .25, 1]) {
    view.rerender(<CompositionViewport {...props} drawingPixelRatio={ratio} />);
    expect(view.container.querySelector('iframe')).toBe(frame);
    expect(view.container.querySelectorAll('iframe')).toHaveLength(1);
    expect(frame.style.width).toBe('100px'); expect(frame.style.height).toBe('50px');
    expect(frame.style.transform).toBe('scale(1, 1)');
    expect(frame.style.opacity).toBe('1');
    expect((view.container.firstChild as HTMLElement).style.width).toBe('100px');
    expect(bridge.update).toHaveBeenLastCalledWith(expect.objectContaining({ pixelRatio: ratio, document: props.frame.document }));
  }
  expect(bridge.dispose).not.toHaveBeenCalled(); expect(JSON.stringify(props.frame.document)).toBe(before);
});

it('uses explicit output density independently of the preview setting', () => {
  const view = render(<CompositionViewport {...input()} drawingPixelRatio={.25} target={{ width: 400, height: 200 }} />);
  const bridge = connect(view.container.querySelector('iframe')!);
  expect(bridge.update).toHaveBeenCalledWith(expect.objectContaining({ pixelRatio: 4 }));
});

it('releases the old realm before initializing a replacement and never revives it on failure', () => {
  const props=input(),view=render(<CompositionViewport {...props}/>);
  const old=view.container.querySelector('iframe')!,oldBridge=connect(old);ready(old);
  const stale=(old.contentWindow as ViewportWindow).__mhFrameReady!;
  view.rerender(<CompositionViewport {...props} generation="2" source={{...source,entry:'http://localhost/build/2/frame.js'}}/>);
  expect(old.isConnected).toBe(false);expect(oldBridge.dispose).toHaveBeenCalledOnce();
  expect(view.container.querySelectorAll('iframe')).toHaveLength(1);
  const candidate=view.container.querySelector('iframe')!;connect(candidate);
  act(()=>stale({buildId:'b',generation:'1',revision:1,time:0,draft:false}));
  expect(props.ready).toHaveBeenCalledTimes(1);
  act(()=>(candidate.contentWindow as ViewportWindow).__mhFrameFailed!('failed'));
  expect(props.failed).toHaveBeenCalledWith('failed');expect(old.isConnected).toBe(false);
  ready(candidate,'2');expect(props.ready).toHaveBeenCalledTimes(2);
});

it('releases a generation even when its module URL is unchanged, while ordinary seeks keep the realm',()=>{
 const props={...input(),preparing:vi.fn()},view=render(<CompositionViewport {...props}/>);
 const old=view.container.querySelector('iframe')!,bridge=connect(old);ready(old);
 view.rerender(<CompositionViewport {...props} frame={{...props.frame,time:1}}/>);
 expect(bridge.dispose).not.toHaveBeenCalled();expect(props.preparing).toHaveBeenCalledTimes(1);
 view.rerender(<CompositionViewport {...props} generation="2"/>);
 expect(bridge.dispose).toHaveBeenCalledOnce();expect(props.preparing).toHaveBeenCalledTimes(2);
 expect(view.container.querySelectorAll('iframe')).toHaveLength(1);
});

it('ignores superseded callbacks and disposes every realm exactly once', () => {
  const props = input(), view = render(<CompositionViewport {...props} />);
  const old = view.container.querySelector('iframe')!, staleReady = (old.contentWindow as ViewportWindow).__mhFrameReady!;
  const oldBridge = connect(old);
  view.rerender(<CompositionViewport {...props} source={{ ...source, entry: 'http://localhost/build/2/frame.js' }} />);
  act(() => staleReady({ buildId: 'b', generation: '1', revision: 1, time: 0, draft: false }));
  expect(props.ready).not.toHaveBeenCalled();
  const bridge = connect(view.container.querySelector('iframe')!);
  view.unmount(); expect(oldBridge.dispose).toHaveBeenCalledOnce(); expect(bridge.dispose).toHaveBeenCalledOnce();
  expect(props.frame.frames.cleanup).toHaveBeenCalledTimes(2);
});

it('releases the previous output surface before preparing a higher-density replacement',()=>{
 const props=input(),view=render(<CompositionViewport {...props}/>);
 const old=view.container.querySelector('iframe')!,oldBridge=connect(old);ready(old);
 view.rerender(<CompositionViewport {...props} target={{width:400,height:200}}/>);
 expect(old.isConnected).toBe(false);expect(oldBridge.dispose).toHaveBeenCalledOnce();
 const candidate=view.container.querySelector('iframe')!,bridge=connect(candidate);
 expect(candidate.style.opacity).toBe('0');
 expect((view.container.firstChild as HTMLElement).style.width).toBe('400px');
 expect(bridge.update).toHaveBeenCalledWith(expect.objectContaining({pixelRatio:4}));
 ready(candidate);expect(candidate.style.opacity).toBe('1');
});
