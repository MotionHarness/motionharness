// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StandardState } from '@motionharness/core/standard-viewport';
import type { StandardPlaybackRuntime } from '../src/view/source.js';
import { StudioViewer } from '../src/view/StudioViewer.js';

const audioMocks = vi.hoisted(() => ({ createStandardAudio: vi.fn() }));
vi.mock('@motionharness/core/standard-audio', async importOriginal => {
  const actual = await importOriginal<typeof import('@motionharness/core/standard-audio')>();
  return {
    ...actual,
    createStandardAudio: (...args: Parameters<typeof actual.createStandardAudio>) => {
      audioMocks.createStandardAudio(...args);
      const [tracks, signal] = args;
      let prepared = 0;
      const prepare = async () => {
        signal.throwIfAborted();
        if (prepared === 0) {
          prepared++;
          await fetch(tracks[0].src, { signal });
        }
      };
      return {
        sampleRate: 48000, numberOfChannels: 2, instanceIds: tracks.map((_, i) => String(i)),
        prepare,
        async render(_start: number, duration: number, abort?: AbortSignal) {
          signal.throwIfAborted();
          abort?.throwIfAborted();
          await prepare();
          const frames = Math.round(duration * 48000);
          return { sampleRate: 48000, channels: [new Float32Array(frames), new Float32Array(frames)] };
        },
      };
    },
  };
});

const settings = { width: 320, height: 180, duration: 3, fps: 20 };
const state: StandardState = {
  projectType: 'standard', buildId: 'build', generation: 'generation', styles: [], sourceCurrent: true,
  schema: { version: 3, projectType: 'standard', runtimeVersion: 1, entry: 'src/scene.js', ...settings },
  document: { revision: 7, settings, audio: [] },
};

afterEach(() => { cleanup(); audioMocks.createStandardAudio.mockClear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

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

  const play = screen.getByRole('button', { name: 'Play preview' });
  const progress = screen.getByRole('slider', { name: 'Preview position' });
  const select = screen.getByRole('combobox', { name: 'Playback speed' }) as HTMLSelectElement;
  expect(play.nextElementSibling).toBe(progress);
  expect(select.previousElementSibling?.tagName).toBe('SMALL');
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

it('reuses decoded Standard audio across speed changes in StudioViewer without refetching', async () => {
  let now = 0, rafId = 0;
  const rafs = new Map<number, FrameRequestCallback>();
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { rafs.set(++rafId, fn); return rafId; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => rafs.delete(id));
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(640);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(360);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const startedRates: number[] = [];
  class StubAudioContext {
    state: AudioContextState = 'running';
    currentTime = 0;
    resume = async () => {};
    suspend = async () => {};
    close = async () => { this.state = 'closed'; };
    createGain = () => ({ gain: { value: 1, setTargetAtTime() {} }, connect() {}, disconnect() {} });
    createBuffer = (_ch: number, length: number, sampleRate: number) => ({
      length, sampleRate, getChannelData: () => new Float32Array(length),
    });
    createBufferSource = () => {
      const node = {
        buffer: null as unknown, playbackRate: { value: 1 },
        onended: null as (() => void) | null,
        connect() {}, disconnect() {}, stop() {},
        start() { startedRates.push(node.playbackRate.value); },
      };
      return node;
    };
    addEventListener() {}
    removeEventListener() {}
  }
  vi.stubGlobal('AudioContext', StubAudioContext);
  const fetchSpy = vi.fn(async () => new Response(new Uint8Array([1])));
  vi.stubGlobal('fetch', fetchSpy);

  const audioState: StandardState = {
    ...state,
    document: { ...state.document, audio: [{ src: 'assets/beat.wav', start: 0, duration: 3 }] },
  };
  type Create = StandardPlaybackRuntime['createPreview'];
  type Preview = ReturnType<Create>;
  const setTarget = vi.fn<Preview['setTarget']>();
  const createPreview = vi.fn<Create>(element => ({ element, setTarget, dispose: vi.fn(async () => {}), invalidate() {} }));
  const audioSources = vi.fn(async () => [{ src: '/build/beat.wav', start: 0, duration: 3 }]);
  const runtime: StandardPlaybackRuntime = { createPreview, audioSources };

  const view = render(<StudioViewer source={{ kind: 'standard', state: audioState, runtime }} locale="en" />);
  const report = createPreview.mock.calls[0][2];
  act(() => {
    const target = setTarget.mock.calls.at(-1)![0];
    report.presented({ ...target, id: 1, buildId: audioState.buildId, generation: audioState.generation });
  });
  const tick = async (ms: number) => {
    await act(async () => {
      now = ms;
      const work = [...rafs.values()];
      rafs.clear();
      work.forEach(fn => fn(now));
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
  };

  fireEvent.click(screen.getByRole('button', { name: 'Play preview' }));
  await tick(0);
  await waitFor(() => expect(startedRates).toContain(1));
  const select = screen.getByRole('combobox', { name: 'Playback speed' });
  fireEvent.change(select, { target: { value: '2' } });
  await tick(16);
  await waitFor(() => expect(startedRates).toContain(2));
  fireEvent.change(select, { target: { value: '3' } });
  await tick(32);
  await waitFor(() => expect(startedRates).toContain(3));

  expect(audioSources).toHaveBeenCalledTimes(1);
  expect(audioMocks.createStandardAudio).toHaveBeenCalledTimes(1);
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  view.unmount();
});
