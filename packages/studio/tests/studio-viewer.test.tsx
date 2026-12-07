// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StandardState } from '@motionharness/core/standard-viewport';
import type { StandardPlaybackRuntime } from '../src/view/source.js';
import { StudioViewer } from '../src/view/StudioViewer.js';

const settings = { width: 320, height: 180, duration: 3, fps: 20 };
const state: StandardState = {
  projectType: 'standard', buildId: 'build', generation: 'generation', styles: [], sourceCurrent: true,
  schema: { version: 3, projectType: 'standard', runtimeVersion: 1, entry: 'src/scene.js', ...settings },
  document: { revision: 7, settings, audio: [] },
};

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('acknowledges only the latest seek and disposes its scene and resize observer', () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(640);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(360);
  const disconnect = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect = disconnect; });
  type Create = StandardPlaybackRuntime['createPreview'];
  type Preview = ReturnType<Create>;
  const dispose = vi.fn(async () => {}), position = vi.fn(), error = vi.fn();
  const setTarget = vi.fn<Preview['setTarget']>();
  const createPreview = vi.fn<Create>(element => ({ element, setTarget, dispose, invalidate() {} }));
  const runtime: StandardPlaybackRuntime = { createPreview, audioSources: vi.fn(async () => []) };
  const view = render(<StudioViewer source={{ kind: 'standard', state, runtime }} initialTime={.25} locale="en" onPositionChange={position} onError={error}/>);
  const report = createPreview.mock.calls[0][2];
  expect(createPreview.mock.calls[0][3]).toMatchObject({ doubleBuffered: true });
  const present = (target: (typeof setTarget.mock.calls)[number][0], buildId = state.buildId) => act(() => report.presented({
    ...target, id: 1, buildId, generation: state.generation,
  }));
  const latest = () => setTarget.mock.calls.at(-1)![0];
  expect(latest().time).toBe(.25);
  present(latest());
  expect(position.mock.lastCall?.[0]).toMatchObject({ time: .25, completed: .25, playing: false });
  const seek = screen.getByRole('slider', { name: 'Preview position' });
  fireEvent.change(seek, { target: { value: '.6' } });
  const stale = latest();
  fireEvent.change(seek, { target: { value: '1.2' } });
  const current = latest();
  expect(current).toMatchObject({ time: 1.2, revision: 7 });
  expect(current.epoch).not.toBe(stale.epoch);
  present(stale); present(current, 'old-build');
  expect(position.mock.lastCall?.[0]).toMatchObject({ time: 1.2, completed: undefined, playing: false });
  present(current);
  expect(position.mock.lastCall?.[0]).toMatchObject({ time: 1.2, completed: 1.2, playing: false });
  expect(runtime.audioSources).not.toHaveBeenCalled();
  view.unmount();
  act(() => report.failed(new Error('Late failure')));
  expect(error).not.toHaveBeenCalled();
  expect(dispose).toHaveBeenCalledOnce();
  expect(disconnect).toHaveBeenCalledOnce();
});

it('exposes five real-time playback speeds in StudioViewer, advances at the chosen rate, and obeys disabled', async () => {
  let now = 0, rafId = 0;
  const rafs = new Map<number, FrameRequestCallback>();
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { rafs.set(++rafId, fn); return rafId; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => rafs.delete(id));
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(640);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(360);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  type Create = StandardPlaybackRuntime['createPreview'];
  type Preview = ReturnType<Create>;
  const setTarget = vi.fn<Preview['setTarget']>();
  const createPreview = vi.fn<Create>(element => ({ element, setTarget, dispose: vi.fn(async () => {}), invalidate() {} }));
  const runtime: StandardPlaybackRuntime = { createPreview, audioSources: vi.fn(async () => []) };

  const view = render(<StudioViewer source={{ kind: 'standard', state, runtime }} locale="en" />);
  const report = createPreview.mock.calls[0][2];
  const present = () => act(() => {
    const target = setTarget.mock.calls.at(-1)![0];
    report.presented({ ...target, id: 1, buildId: state.buildId, generation: state.generation });
  });
  const tick = (ms: number) => act(() => {
    now = ms;
    const work = [...rafs.values()];
    rafs.clear();
    work.forEach(fn => fn(now));
  });

  const select = screen.getByRole('combobox', { name: 'Playback speed' }) as HTMLSelectElement;
  expect([...select.options].map(option => option.textContent)).toEqual(['0.5×', '1×', '1.5×', '2×', '3×']);
  expect(select.value).toBe('1');
  expect(select.hasAttribute('data-active')).toBe(false);
  expect(select.disabled).toBe(false);

  present();
  fireEvent.change(select, { target: { value: '2' } });
  expect(select.value).toBe('2');
  expect(select.hasAttribute('data-active')).toBe(true);

  fireEvent.click(screen.getByRole('button', { name: 'Play preview' }));
  // First tick starts waitForFrame playback at now=0; second tick at 250ms advances 0.5s at 2x.
  tick(0);
  tick(250);
  expect(setTarget.mock.calls.at(-1)![0].time).toBeCloseTo(0.5, 5);

  view.rerender(<StudioViewer source={{ kind: 'standard', state, runtime }} locale="zh-CN" disabled />);
  const zhSelect = screen.getByRole('combobox', { name: '播放倍速' }) as HTMLSelectElement;
  expect(zhSelect.disabled).toBe(true);
});
